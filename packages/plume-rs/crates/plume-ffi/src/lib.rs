//! The library's boundary: one call that takes a method's name and bytes and gives bytes back.
//! What goes over it is JSON.

mod runner;
mod session;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Mutex, PoisonError};

use plume_model::{Error, Result, Schema, Value, json};

pub use runner::{Runner, failure};
pub use session::Session;

static SCHEMAS: Mutex<Vec<Schema>> = Mutex::new(Vec::new());

/// The methods:
/// - `schema`: a schema's spec in, `{ id }` or `{ error }` out. A schema stays open.
/// - `echo`: any JSON in, the same out, as `JSON.stringify(JSON.parse(input))` has it.
/// - `run`: `{ schema, doc, ops }` in, the result of each operation out.
pub fn call(method: &str, input: &[u8]) -> Vec<u8> {
    let result = catch_unwind(AssertUnwindSafe(|| dispatch(method, input)));
    let value = match result {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => failure(&error),
        Err(panic) => {
            let message = panic.downcast_ref::<String>().map(String::as_str);
            let message = message.or_else(|| panic.downcast_ref::<&str>().copied());
            let message = message.unwrap_or_default().into();
            Value::object([("error", "panic".into()), ("message", message)])
        }
    };
    let mut out = Vec::new();
    json::write(&value, &mut out);
    out
}

fn dispatch(method: &str, input: &[u8]) -> Result<Value> {
    let input = json::parse(input)?;
    let mut schemas = SCHEMAS.lock().unwrap_or_else(PoisonError::into_inner);
    match method {
        "schema" => {
            schemas.push(Schema::new(&input)?);
            Ok(Value::object([("id", (schemas.len() - 1).into())]))
        }
        "echo" => Ok(input),
        "run" => {
            let id = input.get("schema").as_int().and_then(|id| usize::try_from(id).ok());
            let schema = id.and_then(|id| schemas.get(id).copied());
            drop(schemas);
            let schema = schema.ok_or_else(|| Error::range("No such schema"))?;
            Ok(run(schema, &input))
        }
        _ => Err(Error::range(format!("No method {method}"))),
    }
}

/// The operations of a case, one after the other on one document, or on one editor's state when
/// the input says how that begins.
pub fn run(schema: Schema, input: &Value) -> Value {
    let ops = input.get("ops").as_array().unwrap_or_default();
    let setup = input.get("state");
    if setup.truthy() {
        return match Session::new(schema, input.get("doc"), setup) {
            Ok(mut session) => Value::array(ops.iter().map(|op| session.run(op)).collect()),
            Err(error) => Value::array(vec![failure(&error)]),
        };
    }
    let mut runner = match Runner::new(schema, input.get("doc")) {
        Ok(runner) => runner,
        Err(error) => return Value::array(vec![failure(&error)]),
    };
    Value::array(ops.iter().map(|op| runner.run(op)).collect())
}

/// # Safety
/// `method` and `input` point to `method_len` and `input_len` bytes that can be read, `out_len` to
/// a `usize` that can be written. The answer is `*out_len` bytes, to be given to `plume_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn plume_call(
    method: *const u8,
    method_len: usize,
    input: *const u8,
    input_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    let bytes = |start: *const u8, len: usize| {
        if len == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(start, len) } }
    };
    let method = String::from_utf8_lossy(bytes(method, method_len));
    let out = call(&method, bytes(input, input_len)).into_boxed_slice();
    unsafe { *out_len = out.len() };
    Box::into_raw(out).cast()
}

/// # Safety
/// `bytes` and `len` are what one `plume_call` gave, and are freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn plume_free(bytes: *mut u8, len: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(bytes, len)) });
}
