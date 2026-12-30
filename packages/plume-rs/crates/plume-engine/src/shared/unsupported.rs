use std::collections::HashSet;

use plume_model::{Schema, Str, Value};
use plume_yjs::{Held, OrderedMap, Out, TypeId, TypeKind};

use super::Binding;
use super::convert::plain_name;
use crate::util::nullish;

/// What an attribute set holds that a node's or a mark's spec has no place for. One of null is none:
/// y-prosemirror writes no null.
fn unknown<'a>(values: impl Iterator<Item = (&'a Str, bool)>, spec: &Value) -> Option<String> {
    let known = spec.get("attrs").as_object();
    let is_known = |name: &Str| known.is_some_and(|known| known.get(name).is_some());
    let mut values = values.filter(|(name, is_none)| !is_none && !is_known(name));
    values.next().map(|(name, _)| name.to_string_lossy())
}

impl Binding {
    /// What in an element the schema has no place for, in words. Conversion says the rest (content that
    /// does not fit): this finds what it passes over in silence, attributes above all.
    /// `known`: elements found to hold nothing of the kind, passed over and added to.
    pub(super) fn unsupported_in(&self, id: TypeId, known: &mut HashSet<TypeId>) -> Option<String> {
        if known.contains(&id) {
            return None;
        }
        let TypeKind::XmlElement(own) = self.doc.kind(id) else { return None };
        let name = own.to_string_lossy();
        let Ok(node_type) = self.schema.node_type_units(own) else {
            return Some(format!("the schema has no node \"{name}\""));
        };
        let attributes = self.doc.map(id);
        let attributes = attributes.iter().map(|(name, value)| {
            let is_none = match value {
                Out::Any(value) => nullish(&value.to_value()),
                Out::Json(value) => nullish(value),
                _ => false,
            };
            (name, is_none)
        });
        if let Some(attribute) = unknown(attributes, node_type.spec()) {
            return Some(format!("the schema's \"{name}\" has no attribute \"{attribute}\""));
        }
        let found = self.doc.held(id).iter().find_map(|held| match held {
            Held::Type(id) if self.is_element(*id) => self.unsupported_in(*id, known),
            Held::Type(id) if self.is_xml_text(*id) => {
                unsupported_in_text(&self.doc.held(*id), self.schema)
            }
            _ => Some(format!("\"{name}\" holds something that is neither an element nor text")),
        });
        if found.is_none() {
            known.insert(id);
        }
        found
    }
}

fn unsupported_in_text(text: &[Held], schema: Schema) -> Option<String> {
    let mut active: OrderedMap<Str, Value> = OrderedMap::default();
    // Formatting counts where there is text under it: Yjs may keep a mark's ends without any.
    let mut changed = false;
    for held in text {
        match held {
            Held::Format(key, Value::Null) => {
                active.remove(key);
                changed = true;
            }
            Held::Format(key, value) => {
                active.set(key.clone(), value.clone());
                changed = true;
            }
            Held::Text(_) if !changed => {}
            Held::Text(_) => {
                changed = false;
                for (key, value) in active.iter() {
                    let own = plain_name(key);
                    let name = own.to_string_lossy();
                    let Some(mark) = schema.mark_type_units(&own) else {
                        return Some(format!("the schema has no mark \"{name}\""));
                    };
                    let values = value.as_object().into_iter().flat_map(|own| own.iter());
                    let values = values.map(|(name, value)| (name, nullish(value)));
                    if let Some(attribute) = unknown(values, mark.spec()) {
                        return Some(format!(
                            "the schema's mark \"{name}\" has no attribute \"{attribute}\""
                        ));
                    }
                }
            }
            _ => return Some("text holds an embedded object".into()),
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formatting_counts_where_there_is_text_under_it() {
        let spec = r#"{"nodes":{"doc":{"content":"text*"},"text":{}},"marks":{"bold":{}}}"#;
        let schema = Schema::new(&Value::parse(spec).unwrap()).unwrap();
        let format = |on: bool| {
            let value = if on { Value::Object(Default::default()) } else { Value::Null };
            Held::Format("nope".into(), value)
        };
        let text = || Held::Text(vec![120]);
        let reason = |held: &[Held]| unsupported_in_text(held, schema);
        assert_eq!(reason(&[text(), format(true), format(false), text()]), None);
        let wanted = Some("the schema has no mark \"nope\"".to_string());
        assert_eq!(reason(&[text(), format(true), text(), format(false)]), wanted);
        assert_eq!(
            reason(&[format(true), Held::Other]).as_deref(),
            Some("text holds an embedded object")
        );
    }
}
