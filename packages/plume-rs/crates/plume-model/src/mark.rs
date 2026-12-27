use std::fmt;
use std::ops::Deref;
use std::sync::{Arc, OnceLock};

use crate::error::{Error, Result};
use crate::schema::{Attrs, MarkType, Schema};
use crate::value::{Value, compare_attrs};

struct MarkData {
    mark_type: MarkType,
    attrs: Attrs,
}

#[derive(Clone)]
pub struct Mark(Arc<MarkData>);

/// A set of marks. Which set it is matters: a node given its own set stays the same node.
#[derive(Clone)]
pub struct Marks(Arc<[Mark]>);

impl Marks {
    pub fn none() -> Marks {
        static NONE: OnceLock<Marks> = OnceLock::new();
        NONE.get_or_init(|| Marks(Arc::new([]))).clone()
    }

    pub fn ptr_eq(&self, other: &Marks) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// `Mark.sameSet`
    pub fn same_set(&self, other: &Marks) -> bool {
        self.ptr_eq(other)
            || (self.len() == other.len() && self.iter().zip(other.iter()).all(|(a, b)| a.eq(b)))
    }

    /// `Mark.setFrom` for an array.
    pub fn set_from(marks: Option<&[Mark]>) -> Marks {
        match marks {
            None | Some([]) => Marks::none(),
            Some(marks) => {
                let mut copy = marks.to_vec();
                copy.sort_by_key(|mark| mark.mark_type().rank());
                Marks(copy.into())
            }
        }
    }

    pub fn to_json(&self) -> Value {
        Value::array(self.iter().map(Mark::to_json).collect())
    }

    pub fn from_json(schema: Schema, json: &[Value]) -> Result<Marks> {
        json.iter()
            .map(|mark| Mark::from_json(schema, mark))
            .collect::<Result<Vec<_>>>()
            .map(Marks::from)
    }
}

impl From<Vec<Mark>> for Marks {
    fn from(marks: Vec<Mark>) -> Marks {
        Marks(marks.into())
    }
}

impl Deref for Marks {
    type Target = [Mark];
    fn deref(&self) -> &[Mark] {
        &self.0
    }
}

impl PartialEq for Mark {
    fn eq(&self, other: &Mark) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
            || (self.0.mark_type == other.0.mark_type
                && compare_attrs(&self.0.attrs, &other.0.attrs))
    }
}

impl Mark {
    pub(crate) fn new(mark_type: MarkType, attrs: Attrs) -> Mark {
        Mark(Arc::new(MarkData { mark_type, attrs }))
    }

    pub fn mark_type(&self) -> MarkType {
        self.0.mark_type
    }

    pub fn attrs(&self) -> &Attrs {
        &self.0.attrs
    }

    pub fn add_to_set(&self, set: &Marks) -> Marks {
        let own = self.mark_type();
        let mut copy: Option<Vec<Mark>> = None;
        let mut placed = false;
        for (i, other) in set.iter().enumerate() {
            if self == other {
                return set.clone();
            }
            if own.excludes(other.mark_type()) {
                copy.get_or_insert_with(|| set[..i].to_vec());
            } else if other.mark_type().excludes(own) {
                return set.clone();
            } else {
                if !placed && other.mark_type().rank() > own.rank() {
                    copy.get_or_insert_with(|| set[..i].to_vec()).push(self.clone());
                    placed = true;
                }
                if let Some(copy) = &mut copy {
                    copy.push(other.clone());
                }
            }
        }
        let mut copy = copy.unwrap_or_else(|| set.to_vec());
        if !placed {
            copy.push(self.clone());
        }
        copy.into()
    }

    pub fn remove_from_set(&self, set: &Marks) -> Marks {
        match set.iter().position(|other| self == other) {
            Some(i) => without(set, i),
            None => set.clone(),
        }
    }

    pub fn is_in_set(&self, set: &[Mark]) -> bool {
        set.contains(self)
    }

    pub fn to_json(&self) -> Value {
        let name = Value::Str(self.mark_type().name().clone());
        if self.attrs().is_empty() {
            Value::object([("type", name)])
        } else {
            Value::object([("type", name), ("attrs", Value::Object(self.attrs().clone()))])
        }
    }

    pub fn from_json(schema: Schema, json: &Value) -> Result<Mark> {
        if !json.truthy() {
            return Err(Error::range("Invalid input for Mark.fromJSON"));
        }
        let name = json.get("type").to_js_string();
        let Some(mark_type) = schema.mark_type_units(&name) else {
            let name = name.to_string_lossy();
            return Err(Error::range(format!("There is no mark type {name} in this schema")));
        };
        mark_type.create(json.get("attrs"))
    }
}

pub(crate) fn without(set: &Marks, index: usize) -> Marks {
    let mut copy = set.to_vec();
    copy.remove(index);
    copy.into()
}

impl fmt::Debug for Mark {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_json().to_json())
    }
}

impl fmt::Debug for Marks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_json().to_json())
    }
}
