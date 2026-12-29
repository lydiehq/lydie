//! The library's boundary: one call that takes a method's name and bytes and gives bytes back.
//! What goes over it is JSON.

mod plume;
mod runner;
mod session;
mod yjs;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use plume_engine::Host;
use plume_model::{Error, Result, Schema, Value, json};
use plume_state::Clock;

pub use runner::{Runner, failure};
pub use session::Session;

static SCHEMAS: Mutex<Vec<Schema>> = Mutex::new(Vec::new());

static HOST: LazyLock<Mutex<Host>> = LazyLock::new(Mutex::default);

/// The engine's methods are `plume_engine::Host`'s, with a JSON array of arguments. An error is
/// `{ error, message }`. The harness has these besides:
/// - `schema`: a schema's spec in, `{ id }` or `{ error }` out. A schema stays open.
/// - `echo`: any JSON in, the same out, as `JSON.stringify(JSON.parse(input))` has it.
/// - `check`: `{ text }` of a definition in, its problems as `[path, message]` out.
/// - `matches`: `{ pattern, texts }` in, for each text the ranges of the first match's groups out.
/// - `html`: `{ definition, html }`, a definition's text and a list, in; for each the slice it is read
///   as and the HTML that slice is written as out, or null.
/// - `clock`: milliseconds in; sessions opened from then on have this time until the next call.
/// - `unguarded`: true or false in; shared pages opened from then on are guarded or not.
/// - `caught`: the lines the engine has written of errors it kept inside a change, since this was last asked.
/// - `fails`: what fails from then on, "reads", "shows" or "" (with the feature `faults`).
/// - `markNames`: `{ schema, marks }` in, the key of each in a shared text out.
/// - `yjs`: one call on a Yjs document, as harness/yjs.ts makes them.
/// - `run`: `{ schema, doc, ops }` in, the result of each operation out.
pub fn call(method: &str, input: &[u8]) -> Vec<u8> {
    let result = catch_unwind(AssertUnwindSafe(|| dispatch(method, input)));
    let value = match result {
        Ok(Ok(out)) => return out,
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

/// What `dispatch` answers itself; the rest is the engine's.
const OWN: [&str; 12] = [
    "caught",
    "fails",
    "html",
    "yjs",
    "schema",
    "echo",
    "check",
    "matches",
    "clock",
    "run",
    "unguarded",
    "markNames",
];

fn dispatch(method: &str, input: &[u8]) -> Result<Vec<u8>> {
    if !OWN.contains(&method) {
        let mut host = HOST.lock().unwrap_or_else(PoisonError::into_inner);
        return Ok(host.call(method, input).unwrap_or_else(|error| {
            let (kind, message) = (error.kind().name().into(), error.message().into());
            Value::object([("error", kind), ("message", message)]).to_json().into_bytes()
        }));
    }
    let input = json::parse(input)?;
    let mut schemas = SCHEMAS.lock().unwrap_or_else(PoisonError::into_inner);
    let answer = match method {
        "schema" => {
            schemas.push(Schema::new(&input)?);
            Value::object([("id", (schemas.len() - 1).into())])
        }
        "echo" => input,
        "check" => plume::check(&input),
        "matches" => plume::matches(&input)?,
        "html" => plume::html(&input)?,
        "yjs" => yjs::call(&input)?,
        "caught" => {
            let lines = plume_engine::take_caught();
            Value::array(lines.iter().map(|line| line.as_str().into()).collect())
        }
        "markNames" => plume::mark_names(&input)?,
        "unguarded" => {
            HOST.lock().unwrap_or_else(PoisonError::into_inner).unguarded = input.truthy();
            Value::Null
        }
        #[cfg(feature = "faults")]
        "fails" => {
            let what = input.as_str().map(|what| what.to_string_lossy()).unwrap_or_default();
            plume_engine::faults::set(&what);
            Value::Null
        }
        #[cfg(not(feature = "faults"))]
        "fails" => return Err(Error::range("Built without the feature `faults`")),
        "clock" => {
            static NOW: AtomicI64 = AtomicI64::new(0);
            NOW.store(input.as_int().unwrap_or(0), Ordering::Relaxed);
            let clock: Clock = Arc::new(|| NOW.load(Ordering::Relaxed));
            HOST.lock().unwrap_or_else(PoisonError::into_inner).clock = Some(clock);
            Value::Null
        }
        _ => {
            let id = input.get("schema").as_int().and_then(|id| usize::try_from(id).ok());
            let schema = id.and_then(|id| schemas.get(id).copied());
            drop(schemas);
            run(schema.ok_or_else(|| Error::range("No such schema"))?, &input)
        }
    };
    let mut out = Vec::new();
    json::write(&answer, &mut out);
    Ok(out)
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
