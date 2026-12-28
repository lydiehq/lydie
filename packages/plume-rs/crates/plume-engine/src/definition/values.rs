//! The values a definition writes as data: attributes from a command's arguments or a rule's match,
//! and text made from a node.

use std::sync::{Arc, LazyLock};

use plume_model::{Node, NodeType, Object, Result, Str, Value};
use regress::Regex;

use crate::names::Names;
use crate::util::{
    attr, attr_named, index_of, is_match, join, lower, nullish, regex, regex_any_case, to_number,
    trim, units, upper,
};

fn typed(given: &Value, value: &Value, names: &Names, node: Option<NodeType>) -> Result<Value> {
    let kind = given.get("type");
    let Some(kind) = kind.as_str() else { return Ok(value.clone()) };
    if kind.is("string") {
        return Ok(value.as_str().map_or(Value::Undefined, |_| value.clone()));
    }
    if kind.is("fold") {
        if matches!(value, Value::Null) {
            return Ok(Value::Null);
        }
        let (Some(open), Some(node)) = (names.open_word(node, value), node) else {
            return Ok(Value::Undefined);
        };
        return Ok(names.fold_value(node, open, None)?.into());
    }
    static DECIMAL: LazyLock<Regex> = LazyLock::new(|| regex(r"^[+-]?\d+(?:\.\d+)?$", ""));
    let mut number = match value {
        Value::Number(number) => *number,
        Value::Str(text) if is_match(&DECIMAL, text) => to_number(value),
        _ => f64::NAN,
    };
    if !number.is_finite() {
        return Ok(Value::Undefined);
    }
    if kind.is("integer") {
        number = number.trunc();
    }
    let bound = |name: &str, or: f64| match given.get(name) {
        Value::Number(bound) => *bound,
        _ => or,
    };
    // Not `clamp`, which panics where the bounds are the wrong way round.
    let number = number.max(bound("min", f64::NEG_INFINITY));
    Ok(number.min(bound("max", f64::INFINITY)).into())
}

/// `node`: the node the value is an attribute of. `None` when a required one is missing, undefined
/// when it is left out.
pub fn read_given(
    given: &Value,
    args: &Value,
    names: &Names,
    node: Option<NodeType>,
) -> Result<Option<Value>> {
    let Value::Object(form) = given else { return Ok(Some(given.clone())) };
    let Some(arg) = form.iter().find(|(name, _)| name.is("arg")).map(|(_, arg)| arg) else {
        let literal = form.iter().find(|(name, _)| name.is("value"));
        return Ok(Some(literal.map_or(given, |(_, value)| value).clone()));
    };
    let held = match args {
        Value::Object(args) => args.get(&arg.to_js_string()).cloned().unwrap_or_default(),
        _ if given.get("alone").truthy() => args.clone(),
        _ => Value::Undefined,
    };
    let mut found = typed(given, &held, names, node)?;
    let required = given.get("required");
    if found.is_undefined() {
        if required.truthy() {
            return Ok(None);
        }
        found = given.get("or").clone();
    }
    let empty = found.as_str().is_some_and(|text| text.is_empty());
    let filled = required.as_str().is_some_and(|required| required.is("filled"));
    Ok(if filled && empty { None } else { Some(found) })
}

/// The groups of a match; one that took no part is none.
pub type Groups = Vec<Option<Str>>;

pub fn read_matched(
    matched: &Value,
    groups: &Groups,
    names: &Names,
    node: Option<NodeType>,
) -> Result<Value> {
    let Value::Object(form) = matched else { return Ok(matched.clone()) };
    let Some(group) = form.iter().find(|(name, _)| name.is("group")).map(|(_, group)| group) else {
        let literal = form.iter().find(|(name, _)| name.is("value"));
        return Ok(literal.map_or(matched, |(_, value)| value).clone());
    };
    let text = group.as_int().and_then(|group| groups.get(usize::try_from(group).ok()?)?.as_ref());
    let is = matched.get("is");
    if !is.is_undefined() {
        return Ok((text == is.as_str() && text.is_some()).into());
    }
    let Some(text) = text.filter(|text| !text.is_empty()) else {
        let or = matched.get("or");
        return Ok(if nullish(or) { Value::Null } else { or.clone() });
    };
    let Some(way) = matched.get("as").as_str() else { return Ok(text.clone().into()) };
    Ok(if way.is("length") {
        text.len().into()
    } else if way.is("integer") {
        to_number(&text.clone().into()).into()
    } else if way.is("lowercase") {
        Str::from(lower(text)).into()
    } else if way.is("fold") {
        let node = node.ok_or_else(|| crate::util::missing("a node"))?;
        names.fold_value(node, text.is("+"), None)?.into()
    } else {
        text.clone().into()
    })
}

/// `{ name: value }` of attributes as `read` gives them, or none when one that is required is
/// missing.
pub fn read_attributes(
    each: &[(Str, Value)],
    mut read: impl FnMut(&Value) -> Result<Option<Value>>,
) -> Result<Option<Object>> {
    let mut out = Object::new();
    for (name, value) in each {
        let Some(found) = read(value)? else { return Ok(None) };
        if !found.is_undefined() {
            out.set(name.clone(), found);
        }
    }
    Ok(Some(out))
}

/// Links and embeds of pages in double brackets: `[[target#heading|alias]]`, `[[target#^block]]`.
pub struct Reference {
    pub target: Str,
    pub heading: Option<Str>,
    pub block_id: Option<Str>,
    pub alias: Option<Str>,
}

fn filled(text: &[u16]) -> Option<Str> {
    (!text.is_empty()).then(|| text.into())
}

pub fn parse_reference(inner: &[u16]) -> Reference {
    let split = |text: &[u16], by: char| text.iter().position(|unit| *unit == by as u16);
    let pipe = split(inner, '|');
    let reference = &inner[..pipe.unwrap_or(inner.len())];
    let alias = pipe.and_then(|at| filled(trim(&inner[at + 1..])));
    let hash = split(reference, '#');
    let target = trim(&reference[..hash.unwrap_or(reference.len())]).into();
    let fragment = hash.map_or(&[][..], |at| trim(&reference[at + 1..]));
    match fragment.strip_prefix(&[u16::from(b'^')]) {
        Some(block) => Reference { target, heading: None, block_id: filled(block), alias },
        None => Reference { target, heading: filled(fragment), block_id: None, alias },
    }
}

impl Reference {
    pub fn attrs(&self) -> Value {
        Value::object([
            ("target", self.target.clone().into()),
            ("heading", self.heading.clone().into()),
            ("blockId", self.block_id.clone().into()),
            ("alias", self.alias.clone().into()),
        ])
    }
}

/// The text between the brackets.
fn reference_source(node: &Node) -> Vec<u16> {
    let part = |name: &str| attr_named(node.attrs(), name);
    let mut out = part("target").to_js_string().to_vec();
    let (heading, block) = (part("heading"), part("blockId"));
    if heading.truthy() {
        out.extend(units("#"));
        out.extend_from_slice(&heading.to_js_string());
    } else if block.truthy() {
        out.extend(units("#^"));
        out.extend_from_slice(&block.to_js_string());
    }
    if part("alias").truthy() {
        out.extend(units("|"));
        out.extend_from_slice(&part("alias").to_js_string());
    }
    out
}

fn reference_label(node: &Node) -> Vec<u16> {
    let part = |name: &str| attr_named(node.attrs(), name);
    if part("alias").truthy() {
        return part("alias").to_js_string().to_vec();
    }
    let mut parts: Vec<Vec<u16>> = Vec::new();
    for name in ["target", "heading"] {
        if part(name).truthy() {
            parts.push(part(name).to_js_string().to_vec());
        }
    }
    if part("blockId").truthy() {
        parts.push([units("^"), part("blockId").to_js_string().to_vec()].concat());
    }
    join(parts.iter().map(Vec::as_slice), &units(" > "))
}

/// The page or file a node names, whichever way its attributes hold it.
pub fn referenced(node: &Node) -> Reference {
    parse_reference(&reference_source(node))
}

pub fn is_image_target(target: &[u16]) -> bool {
    static IMAGE: LazyLock<Regex> =
        LazyLock::new(|| regex_any_case(r"\.(png|jpe?g|gif|svg|webp|avif|bmp)$"));
    let end = target.iter().position(|unit| *unit == u16::from(b'#')).unwrap_or(target.len());
    is_match(&IMAGE, trim(&target[..end]))
}

/// The text of an image's alt or alias, without the width and alignment written after it
/// (`A cat|right|300`). `keep`: how many leading parts are text whatever they say.
pub fn image_text(value: Option<&Str>, keep: usize) -> Vec<u16> {
    static OPTIONS: LazyLock<[Regex; 2]> = LazyLock::new(|| {
        [
            regex(r"^\s*(?=0*[1-9])\d{1,5}(?:x\d{1,5})?\s*$", ""),
            regex_any_case(r"^\s*(?:left|center|right)\s*$"),
        ]
    });
    let pipe = u16::from(b'|');
    let Some(value) = value else { return Vec::new() };
    let mut parts: Vec<&[u16]> = value.split(|unit| *unit == pipe).collect();
    for option in OPTIONS.iter() {
        if parts.len() > keep && parts.last().is_some_and(|last| is_match(option, last)) {
            parts.pop();
        }
    }
    join(parts, &[pipe])
}

/// Text made from a node.
#[derive(Clone, Debug)]
pub enum TextValue {
    Text(Str),
    Content,
    Join(Vec<TextValue>),
    Attr { name: Str, capitalised: bool, or: Option<Box<TextValue>> },
    Builtin { name: Str, attr: Str, or: Option<Box<TextValue>> },
}

impl TextValue {
    /// Of a definition that is known to be right.
    pub fn read(value: &Value) -> TextValue {
        let or = value.get("or");
        let or = (!or.is_undefined()).then(|| Box::new(TextValue::read(or)));
        let attr = value.get("attr").as_str().cloned().unwrap_or_else(|| "".into());
        if let Some(text) = value.as_str() {
            TextValue::Text(text.clone())
        } else if !value.get("content").is_undefined() {
            TextValue::Content
        } else if let Some(parts) = value.get("join").as_array() {
            TextValue::Join(parts.iter().map(TextValue::read).collect())
        } else if let Some(name) = value.get("builtin").as_str() {
            TextValue::Builtin { name: name.clone(), attr, or }
        } else {
            TextValue::Attr { name: attr, capitalised: value.get("as").truthy(), or }
        }
    }
}

pub fn text_of(value: &TextValue, node: &Node) -> Result<Str> {
    let (text, or): (Str, _) = match value {
        TextValue::Text(text) => return Ok(text.clone()),
        TextValue::Content => return Ok(node.text_content()?.into()),
        TextValue::Join(parts) => {
            let mut out = Vec::new();
            for part in parts {
                out.extend_from_slice(&text_of(part, node)?);
            }
            return Ok(out.into());
        }
        TextValue::Attr { name, capitalised, or } => {
            let held = attr(node.attrs(), name);
            let mut text = if nullish(held) { "".into() } else { held.to_js_string() };
            if *capitalised && !text.is_empty() {
                text = [upper(&text[..1]), text[1..].to_vec()].concat().into();
            }
            (text, or)
        }
        TextValue::Builtin { name, attr: of, or } => {
            let text = if name.is("referenceLabel") {
                reference_label(node)
            } else if name.is("referenceSource") {
                reference_source(node)
            } else if name.is("imageAlt") {
                image_text(attr(node.attrs(), of).as_str(), 1)
            } else {
                let Reference { target, alias, .. } = referenced(node);
                if is_image_target(&target) {
                    let text = image_text(alias.as_ref(), 0);
                    if text.is_empty() { target.to_vec() } else { text }
                } else {
                    [units("Embedded "), target.to_vec()].concat()
                }
            };
            (text.into(), or)
        }
    };
    match or {
        Some(or) if text.is_empty() => text_of(or, node),
        _ => Ok(text),
    }
}

/// `args` as an object to read members of; anything else has none.
pub fn args_of(args: &Value) -> Arc<Object> {
    args.as_object().cloned().unwrap_or_else(|| crate::util::no_attrs().clone())
}

pub fn contains(text: &[u16], unit: char) -> bool {
    index_of(text, &[unit as u16], 0).is_some()
}
