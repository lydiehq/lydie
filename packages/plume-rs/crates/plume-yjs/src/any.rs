use std::sync::Arc;

use plume_model::{Object, Str, Value};

/// What Yjs keeps in arrays, maps and attributes: JSON, and bytes and long whole numbers.
#[derive(Clone, Debug)]
pub enum Any {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    BigInt(i64),
    Str(Str),
    /// Keys in JavaScript's order.
    Object(Arc<Vec<(Str, Any)>>),
    Array(Arc<Vec<Any>>),
    Buffer(Arc<[u8]>),
}

impl Any {
    pub fn object(entries: Vec<(Str, Any)>) -> Any {
        // The order and the last of two of a name are an object's.
        let order = entries.iter().zip(0..).map(|((key, _), i)| (key.clone(), Value::from(i)));
        let order = Object::from_entries(order.collect());
        let mut entries: Vec<Option<(Str, Any)>> = entries.into_iter().map(Some).collect();
        let ordered = order.iter().filter_map(|(_, at)| {
            entries.get_mut(usize::try_from(at.as_int()?).ok()?).and_then(Option::take)
        });
        Any::Object(Arc::new(ordered.collect()))
    }

    /// Bytes become a list of numbers, a long number a number.
    pub fn to_value(&self) -> Value {
        match self {
            Any::Undefined => Value::Undefined,
            Any::Null => Value::Null,
            Any::Bool(value) => Value::Bool(*value),
            Any::Number(number) => Value::Number(*number),
            Any::BigInt(number) => Value::Number(*number as f64),
            Any::Str(text) => Value::Str(text.clone()),
            Any::Object(entries) => {
                let entries = entries.iter().map(|(key, value)| (key.clone(), value.to_value()));
                Value::Object(Arc::new(Object::from_entries(entries.collect())))
            }
            Any::Array(items) => Value::array(items.iter().map(Any::to_value).collect()),
            Any::Buffer(bytes) => {
                Value::array(bytes.iter().map(|byte| usize::from(*byte).into()).collect())
            }
        }
    }
}

impl From<&Value> for Any {
    fn from(value: &Value) -> Any {
        match value {
            Value::Undefined => Any::Undefined,
            Value::Null => Any::Null,
            Value::Bool(value) => Any::Bool(*value),
            Value::Number(number) => Any::Number(*number),
            Value::Str(text) => Any::Str(text.clone()),
            Value::Array(items) => Any::Array(Arc::new(items.iter().map(Any::from).collect())),
            Value::Object(entries) => {
                let entries = entries.iter().map(|(key, value)| (key.clone(), value.into()));
                Any::Object(Arc::new(entries.collect()))
            }
        }
    }
}
