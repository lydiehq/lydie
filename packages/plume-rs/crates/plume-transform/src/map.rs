use std::sync::Arc;

use plume_model::{Error, Result, Value};

/// Something positions can be mapped through. `assoc` is the side a position stays with when
/// content is inserted right at it: -1 before, 1 after.
pub trait Mappable {
    fn map(&self, pos: i64, assoc: i64) -> i64;
    fn map_result(&self, pos: i64, assoc: i64) -> MapResult;
}

const DEL_BEFORE: u8 = 1;
const DEL_AFTER: u8 = 2;
const DEL_ACROSS: u8 = 4;
const DEL_SIDE: u8 = 8;

const FACTOR: i64 = 1 << 16;

fn recover_index(value: i64) -> usize {
    (value & (FACTOR - 1)) as usize
}

fn recover_offset(value: i64) -> i64 {
    value >> 16
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MapResult {
    pub pos: i64,
    pub del_info: u8,
    /// The number of a range times one plus an offset in it times 2^16: how the mirror of this
    /// map finds the position again.
    pub recover: Option<i64>,
}

impl MapResult {
    pub fn deleted(&self) -> bool {
        self.del_info & DEL_SIDE > 0
    }

    pub fn deleted_before(&self) -> bool {
        self.del_info & (DEL_BEFORE | DEL_ACROSS) > 0
    }

    pub fn deleted_after(&self) -> bool {
        self.del_info & (DEL_AFTER | DEL_ACROSS) > 0
    }

    pub fn deleted_across(&self) -> bool {
        self.del_info & DEL_ACROSS > 0
    }
}

/// The ranges a step replaced, as `[start, old size, new size]`.
#[derive(Clone, Debug, PartialEq)]
pub struct StepMap {
    ranges: Arc<[[i64; 3]]>,
    inverted: bool,
}

impl StepMap {
    pub fn new(ranges: &[[i64; 3]]) -> StepMap {
        StepMap { ranges: ranges.into(), inverted: false }
    }

    pub fn empty() -> StepMap {
        StepMap::new(&[])
    }

    pub fn offset(n: i64) -> StepMap {
        match n {
            0 => StepMap::empty(),
            n if n < 0 => StepMap::new(&[[0, -n, 0]]),
            n => StepMap::new(&[[0, 0, n]]),
        }
    }

    pub fn ranges(&self) -> &[[i64; 3]] {
        &self.ranges
    }

    pub fn is_inverted(&self) -> bool {
        self.inverted
    }

    pub fn invert(&self) -> StepMap {
        // The empty map is its own inverse.
        StepMap { ranges: self.ranges.clone(), inverted: !self.inverted && !self.ranges.is_empty() }
    }

    fn sizes(&self, range: &[i64; 3]) -> (i64, i64) {
        if self.inverted { (range[2], range[1]) } else { (range[1], range[2]) }
    }

    pub fn recover(&self, value: i64) -> Option<i64> {
        let index = recover_index(value);
        let mut diff = 0;
        if !self.inverted {
            for range in self.ranges.get(..index)? {
                diff += range[2] - range[1];
            }
        }
        Some(self.ranges.get(index)?[0] + diff + recover_offset(value))
    }

    fn map_inner(&self, pos: i64, assoc: i64) -> MapResult {
        let mut diff = 0;
        for (i, range) in self.ranges.iter().enumerate() {
            let start = range[0] - if self.inverted { diff } else { 0 };
            if start > pos {
                break;
            }
            let (old_size, new_size) = self.sizes(range);
            let end = start + old_size;
            if pos <= end {
                let side = if old_size == 0 {
                    assoc
                } else if pos == start {
                    -1
                } else if pos == end {
                    1
                } else {
                    assoc
                };
                let result = start + diff + if side < 0 { 0 } else { new_size };
                let recover = if pos == if assoc < 0 { start } else { end } {
                    None
                } else {
                    Some(i as i64 + (pos - start) * FACTOR)
                };
                let mut del_info = 0;
                if old_size != 0 {
                    del_info |= if pos == start {
                        DEL_AFTER
                    } else if pos == end {
                        DEL_BEFORE
                    } else {
                        DEL_ACROSS
                    };
                    if pos != if assoc < 0 { start } else { end } {
                        del_info |= DEL_SIDE;
                    }
                }
                return MapResult { pos: result, del_info, recover };
            }
            diff += new_size - old_size;
        }
        MapResult { pos: pos + diff, del_info: 0, recover: None }
    }

    pub fn touches(&self, pos: i64, recover: i64) -> bool {
        let index = recover_index(recover);
        let mut diff = 0;
        for (i, range) in self.ranges.iter().enumerate() {
            let start = range[0] - if self.inverted { diff } else { 0 };
            if start > pos {
                break;
            }
            let (old_size, new_size) = self.sizes(range);
            if pos <= start + old_size && i == index {
                return true;
            }
            diff += new_size - old_size;
        }
        false
    }

    /// Call `f` with each range's old start, old end, new start and new end.
    pub fn for_each(&self, mut f: impl FnMut(i64, i64, i64, i64)) {
        let mut diff = 0;
        for range in self.ranges.iter() {
            let old_start = range[0] - if self.inverted { diff } else { 0 };
            let new_start = range[0] + if self.inverted { 0 } else { diff };
            let (old_size, new_size) = self.sizes(range);
            f(old_start, old_start + old_size, new_start, new_start + new_size);
            diff += new_size - old_size;
        }
    }

    /// The ranges as JavaScript keeps them, in one flat array.
    pub fn ranges_json(&self) -> Value {
        Value::array(self.ranges.iter().flatten().map(|number| (*number).into()).collect())
    }

    /// JavaScript's `toString`.
    pub fn debug_text(&self) -> String {
        format!("{}{}", if self.inverted { "-" } else { "" }, self.ranges_json().to_json())
    }
}

impl Mappable for StepMap {
    fn map(&self, pos: i64, assoc: i64) -> i64 {
        self.map_inner(pos, assoc).pos
    }

    fn map_result(&self, pos: i64, assoc: i64) -> MapResult {
        self.map_inner(pos, assoc)
    }
}

/// Maps one after the other. Two of them can be each other's mirror, a step and its inverse, so
/// a position that the first deletes comes back where it was.
#[derive(Clone, Debug, Default)]
pub struct Mapping {
    maps: Arc<Vec<StepMap>>,
    mirror: Option<Arc<Vec<usize>>>,
    from: usize,
    to: usize,
}

impl Mapping {
    pub fn new(maps: Vec<StepMap>) -> Mapping {
        let to = maps.len();
        Mapping { maps: Arc::new(maps), mirror: None, from: 0, to }
    }

    pub fn maps(&self) -> &[StepMap] {
        &self.maps
    }

    pub fn from(&self) -> usize {
        self.from
    }

    pub fn to(&self) -> usize {
        self.to
    }

    pub fn slice(&self, from: usize, to: usize) -> Mapping {
        Mapping { from, to: to.min(self.maps.len()), ..self.clone() }
    }

    pub fn slice_from(&self, from: usize) -> Mapping {
        self.slice(from, self.maps.len())
    }

    pub fn append_map(&mut self, map: StepMap, mirrors: Option<usize>) {
        Arc::make_mut(&mut self.maps).push(map);
        self.to = self.maps.len();
        if let Some(mirrors) = mirrors {
            self.set_mirror(self.maps.len() - 1, mirrors);
        }
    }

    pub fn append_mapping(&mut self, mapping: &Mapping) {
        let start_size = self.maps.len();
        for i in mapping.from..mapping.to {
            let mirror =
                mapping.get_mirror(i).filter(|mirror| *mirror < i && *mirror >= mapping.from);
            let mirror = mirror.map(|mirror| start_size + (mirror - mapping.from));
            self.append_map(mapping.maps[i].clone(), mirror);
        }
    }

    pub fn get_mirror(&self, n: usize) -> Option<usize> {
        let mirror = self.mirror.as_ref()?;
        let at = mirror.iter().position(|other| *other == n)?;
        mirror.get(at ^ 1).copied()
    }

    pub fn set_mirror(&mut self, n: usize, m: usize) {
        Arc::make_mut(self.mirror.get_or_insert_default()).extend([n, m]);
    }

    pub fn append_mapping_inverted(&mut self, mapping: &Mapping) {
        let total_size = self.maps.len() + mapping.to.saturating_sub(mapping.from);
        for i in (mapping.from..mapping.to).rev() {
            let mirror = mapping.get_mirror(i).filter(|mirror| *mirror > i && *mirror < mapping.to);
            let mirror = mirror.map(|mirror| total_size - (mirror - mapping.from) - 1);
            self.append_map(mapping.maps[i].invert(), mirror);
        }
    }

    pub fn invert(&self) -> Mapping {
        let mut inverse = Mapping::default();
        inverse.append_mapping_inverted(self);
        inverse
    }
}

impl Mappable for Mapping {
    fn map(&self, pos: i64, assoc: i64) -> i64 {
        if self.mirror.is_some() {
            return self.map_result(pos, assoc).pos;
        }
        let maps = self.maps.get(self.from..self.to).unwrap_or_default();
        maps.iter().fold(pos, |pos, map| map.map(pos, assoc))
    }

    fn map_result(&self, mut pos: i64, assoc: i64) -> MapResult {
        let mut del_info = 0;
        let mut i = self.from;
        while i < self.to {
            let result = self.maps[i].map_result(pos, assoc);
            if let Some(recover) = result.recover
                && let Some(mirror) = self.get_mirror(i)
                && mirror > i
                && mirror < self.to
                && let Some(recovered) = self.maps[mirror].recover(recover)
            {
                i = mirror + 1;
                pos = recovered;
                continue;
            }
            del_info |= result.del_info;
            pos = result.pos;
            i += 1;
        }
        MapResult { pos, del_info, recover: None }
    }
}

/// The number of a step's JSON, which must be there and be a whole one.
pub(crate) fn number(json: &Value, name: &str, step: &str) -> Result<i64> {
    let number = json.get(name).as_int();
    number.ok_or_else(|| Error::range(format!("Invalid input for {step}.fromJSON")))
}
