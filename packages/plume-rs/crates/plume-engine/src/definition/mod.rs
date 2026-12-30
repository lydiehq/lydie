//! A definition (`packages/plume/SPEC.md`): its shape, what it names, and what the engine makes of it.

mod load;
pub mod registry;
mod shape;
pub mod values;

use plume_model::{Schema, Value};

pub use load::{
    BlockDef, BlockKind, Chain, Fill, GridPart, Key, LoadOptions, Marker, Params, Preset, Rule,
    Step, Style, Syntax, View, with_grid,
};

/// What is wrong with a definition, and where: `commands.bold[0].mark`.
#[derive(Clone, Debug)]
pub struct Issue {
    pub path: String,
    pub message: String,
}

fn issue(path: impl Into<String>, message: impl Into<String>) -> Issue {
    Issue { path: path.into(), message: message.into() }
}

/// A definition from its text, checked whole: that no member is there twice, its shape, then what
/// it names.
pub fn read_definition(text: &str, options: &LoadOptions) -> Result<Preset, Vec<Issue>> {
    let document = Value::parse(text).map_err(|error| vec![issue("", error.message())])?;
    let twice = shape::repeated_members(text);
    if !twice.is_empty() {
        let twice =
            twice.iter().map(|path| issue(shape::path_text(path), "the member is there twice"));
        return Err(twice.collect());
    }
    let wrong = shape::check(&document);
    if !wrong.is_empty() {
        let wrong = wrong.into_iter();
        return Err(wrong.map(|(path, message)| issue(shape::path_text(&path), message)).collect());
    }
    load_definition(&document, options)
}

/// A document whose shape is known to be right.
pub fn load_definition(document: &Value, options: &LoadOptions) -> Result<Preset, Vec<Issue>> {
    load::load(document, options)
}

/// The definition's schema, for a document of it before the rest is loaded.
pub fn schema_of(document: &Value) -> plume_model::Result<Schema> {
    load::schema_from(document.get("schema"))
}
