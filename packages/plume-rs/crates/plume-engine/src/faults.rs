//! For the fuzzer: what the binding does with a page fails while it says so.

use std::sync::{Mutex, PoisonError};

use plume_model::Result;

static FAILS: Mutex<String> = Mutex::new(String::new());

/// "reads", "shows" or, for neither, an empty text.
pub fn set(what: &str) {
    *FAILS.lock().unwrap_or_else(PoisonError::into_inner) = what.into();
}

pub(crate) fn meet(what: &str) -> Result<()> {
    let fails = *FAILS.lock().unwrap_or_else(PoisonError::into_inner) == what;
    if fails { Err(crate::util::other("planted")) } else { Ok(()) }
}
