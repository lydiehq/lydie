//! What the harness asks of the engine besides its host API.

use plume_engine::definition::{LoadOptions, read_definition};
use plume_model::{Error, ErrorKind, Result, Value};

use crate::runner::list;

/// The problems of the definition in `text`, each with its path.
pub fn check(input: &Value) -> Value {
    let text = input.get("text").to_js_string().to_string_lossy();
    let issues = read_definition(&text, &LoadOptions::default()).err().unwrap_or_default();
    list(&issues, |issue| vec![issue.path.as_str().into(), issue.message.as_str().into()].into())
}

/// What a pattern matches in each of the texts: every group, or null.
pub fn matches(input: &Value) -> Result<Value> {
    let pattern = input.get("pattern").to_js_string();
    let units = pattern.iter().map(|unit| u32::from(*unit));
    let regex = regress::Regex::from_unicode(units, regress::Flags::default())
        .map_err(|error| Error::new(ErrorKind::Syntax, error.text))?;
    let texts = input.get("texts").as_array().unwrap_or_default();
    Ok(list(texts, |text| {
        let text = text.to_js_string();
        let found = regex.find_from_ucs2(&text, 0).next();
        found
            .map(|found| {
                list(found.groups(), |group| {
                    group.map(|at| Value::from(vec![at.start.into(), at.end.into()])).into()
                })
            })
            .into()
    }))
}
