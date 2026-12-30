//! `safely` in packages/plume/src/safely.ts: an error in what runs while a change goes to or from Yjs ends there.

use std::sync::{Mutex, PoisonError};

use plume_model::Result;

/// A host that never asks for them keeps these many.
const KEPT: usize = 100;

static CAUGHT: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// What was done, or none and a line that says what was not.
pub fn safely<T>(what: &str, done: Result<T>) -> Option<T> {
    let error = match done {
        Ok(done) => return Some(done),
        Err(error) => error,
    };
    let line = format!("plume: {what}: {error}");
    eprintln!("{line}");
    let mut caught = CAUGHT.lock().unwrap_or_else(PoisonError::into_inner);
    if caught.len() < KEPT {
        caught.push(line);
    }
    None
}

/// The lines since it was last asked.
pub fn take_caught() -> Vec<String> {
    std::mem::take(&mut CAUGHT.lock().unwrap_or_else(PoisonError::into_inner))
}
