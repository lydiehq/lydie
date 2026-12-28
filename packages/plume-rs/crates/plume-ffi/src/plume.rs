//! What the harness asks of the engine besides its host API.

use std::sync::{Arc, Mutex, PoisonError};

use plume_engine::definition::{LoadOptions, Preset, read_definition};
use plume_engine::html::{read_html, write_html};
use plume_engine::mark_name;
use plume_model::{Error, ErrorKind, Mark, Result, Str, Value};

use crate::runner::{attempt, list};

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

/// The key each of `marks` has in a shared text, by the schema's spec.
pub fn mark_names(input: &Value) -> Result<Value> {
    let schema = plume_model::Schema::new(input.get("schema"))?;
    let marks = input.get("marks").as_array().unwrap_or_default().iter();
    let names = marks.map(|mark| Ok(mark_name(&Mark::from_json(schema, mark)?).into()));
    names.collect::<Result<Vec<Value>>>().map(Value::array)
}

/// Each of `html` as the definition's schema reads it, and that written again.
pub fn html(input: &Value) -> Result<Value> {
    type Known = Mutex<Vec<(Str, Arc<Preset>)>>;
    static KNOWN: Known = Mutex::new(Vec::new());
    let text = input.get("definition").to_js_string();
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    let preset = match known.iter().find(|(own, _)| *own == text) {
        Some((_, preset)) => preset.clone(),
        None => {
            let preset = read_definition(&text.to_string_lossy(), &LoadOptions::default());
            let preset = preset.map_err(|_| Error::range("Not a definition"))?;
            known.push((text, Arc::new(preset)));
            known[known.len() - 1].1.clone()
        }
    };
    drop(known);
    let read = |html: &Value| -> Result<Value> {
        let slice = read_html(&html.to_js_string(), &preset.names)?;
        let written: Str = write_html(&slice.content, &preset.names)?.into();
        Ok(Value::array(vec![slice.to_json(), written.into()]))
    };
    let all = input.get("html").as_array().unwrap_or_default().iter();
    Ok(Value::array(all.map(|html| attempt(read(html))).collect()))
}
