//! Blocks and inline nodes no other app knows, as the elements a definition gives them (`Block.html`),
//! so what is copied in one app that has them is the same block in another.

use std::sync::Arc;

use plume_model::{Node, NodeType, Object, Result, Str, Value};

use super::lists::{number, text_in};
use super::parse::Element;
use crate::definition::values::{TextValue, text_of};
use crate::names::Names;
use crate::util::nullish;

#[derive(Clone, Debug)]
pub struct HtmlAttribute {
    pub attribute: Str,
    pub data: Str,
    /// "json", "number" or "fold".
    pub kind: Option<Str>,
    pub or: Value,
    pub always: bool,
}

/// The element a node is on the clipboard.
#[derive(Clone, Debug)]
pub struct HtmlSpec {
    pub tag: Str,
    pub kind: Str,
    pub attributes: Vec<HtmlAttribute>,
    /// The attribute of a second element around the content, "" for one without.
    pub content: Option<Str>,
    /// The attribute of what other apps show ahead of the content, and that.
    pub caption: Option<(Str, TextValue)>,
    pub text_attribute: Option<Str>,
    pub text: Option<TextValue>,
}

impl HtmlSpec {
    /// Of a definition that is known to be right.
    pub fn read(html: &Value) -> HtmlSpec {
        let word = |value: &Value| value.as_str().cloned();
        let text = |name: &str| word(html.get(name)).unwrap_or_else(|| "".into());
        let attributes = html.get("attributes").as_array().unwrap_or_default().iter();
        let attributes = attributes.map(|each| HtmlAttribute {
            attribute: each.get("attribute").to_js_string(),
            data: each.get("data").to_js_string(),
            kind: word(each.get("as")),
            or: each.get("or").clone(),
            always: each.get("always").truthy(),
        });
        let caption = html.get("caption");
        let shown = html.get("text");
        HtmlSpec {
            tag: text("tag"),
            kind: text("type"),
            attributes: attributes.collect(),
            content: word(html.get("content")),
            caption: caption.truthy().then(|| {
                (caption.get("data").to_js_string(), TextValue::read(caption.get("text")))
            }),
            text_attribute: word(html.get("textAttribute")),
            text: (!shown.is_undefined()).then(|| TextValue::read(shown)),
        }
    }
}

pub struct Own {
    pub node_type: NodeType,
    pub attrs: Value,
    /// Where a container's blocks are; for the others the text they hold.
    pub content: Arc<Element>,
    pub text: Str,
}

fn read(kind: Option<&Str>, text: &Str, names: &Names, node_type: NodeType) -> Result<Value> {
    let Some(kind) = kind else { return Ok(text.clone().into()) };
    if kind.is("json") {
        let value = Value::parse(&text.to_string_lossy()).unwrap_or_default();
        let held = matches!(value, Value::Object(_) | Value::Array(_));
        return Ok(if held { value } else { Value::Null });
    }
    if kind.is("number") {
        let value = number(Some(text));
        return Ok(if value > 0.0 { value.into() } else { Value::Null });
    }
    let words = names.fold_of_type(node_type).map_or(&[][..], |fold| &fold.values);
    let own = [("open".into(), "closed".into())];
    for (open, closed) in own.iter().chain(words) {
        if text == open || text == closed {
            return names.fold_value(node_type, text == open, None).map(Value::from);
        }
    }
    Ok(Value::Null)
}

/// What block or inline node an element stands for, when the definition and the schema have it.
pub fn read_own(element: &Arc<Element>, names: &Names) -> Result<Option<Own>> {
    let Some(said) = element.attr("data-type").filter(|said| !said.is_empty()) else {
        return Ok(None);
    };
    let Some((node_type, html)) = names.html.iter().find(|(_, html)| html.kind == *said) else {
        return Ok(None);
    };
    let Some(node_type) = *node_type else { return Ok(None) };
    let mut inner = element.children.iter().filter_map(|child| child.element());
    let content = match &html.content {
        Some(content) if !content.is_empty() => {
            inner.find(|child| child.attrs.iter().any(|(name, _)| name == content))
        }
        Some(_) => inner.find(|child| child.tag == "div"),
        None => None,
    };
    let text = element.attr("data-source").cloned().unwrap_or_else(|| {
        let mut text = Vec::new();
        element.children.iter().for_each(|child| text_in(child, &mut text));
        text.into()
    });
    let mut attrs = Object::new();
    for HtmlAttribute { attribute, data, kind, or, .. } in &html.attributes {
        let held = element.attrs.iter().find(|(name, _)| {
            name.strip_prefix(&crate::util::units("data-")[..]).is_some_and(|own| own == &data[..])
        });
        let held = held.map(|(_, held)| held).filter(|held| !held.is_empty());
        let mut value = match held {
            Some(held) => read(kind.as_ref(), held, names, node_type)?,
            None => Value::Null,
        };
        if nullish(&value) {
            value = if or.is_undefined() { Value::Null } else { or.clone() };
        }
        attrs.set(attribute.clone(), value);
    }
    if let Some(attribute) = &html.text_attribute {
        attrs.set(attribute.clone(), text.clone().into());
    }
    let attrs = Value::Object(Arc::new(attrs));
    let content = content.unwrap_or(element).clone();
    Ok(Some(Own { node_type, attrs, content, text }))
}

pub struct Tag {
    pub tag: Str,
    /// Their names without `data-`.
    pub attrs: Vec<(Str, Str)>,
    /// What other apps show ahead of the content (HTML).
    pub before: Vec<u16>,
    pub inside: Option<Str>,
    /// What other apps show of a node whose content is not blocks.
    pub text: Str,
}

fn written(html: &HtmlSpec, node: &Node, names: &Names) -> Vec<(Str, Str)> {
    let mut attrs: Vec<(Str, Str)> = vec![("type".into(), html.kind.clone())];
    for HtmlAttribute { attribute, data, kind, always, .. } in &html.attributes {
        let held = crate::util::attr(node.attrs(), attribute);
        let is = |name: &str| kind.as_ref().is_some_and(|kind| kind.is(name));
        let value = if is("json") {
            let json = if nullish(held) { "{}".into() } else { held.to_json() };
            json.as_str().into()
        } else if is("fold") {
            let word = if names.is_closed(node) { "closed" } else { "open" };
            if names.is_foldable(node) { word.into() } else { Value::Null }
        } else {
            held.clone()
        };
        let empty = nullish(&value) || value.as_str().is_some_and(|text| text.is_empty());
        if !*always && empty {
            continue;
        }
        let value = value.to_js_string();
        match attrs.iter_mut().find(|(name, _)| name == data) {
            Some(own) => own.1 = value,
            None => attrs.push((data.clone(), value)),
        }
    }
    attrs
}

/// The element for one of these nodes; none for any other node.
pub fn write_own(
    node: &Node,
    names: &Names,
    escape: impl Fn(&[u16]) -> Vec<u16>,
) -> Result<Option<Tag>> {
    let of = |(own, _): &&(Option<NodeType>, HtmlSpec)| *own == Some(node.node_type());
    let Some((_, html)) = names.html.iter().find(of) else { return Ok(None) };
    // A toggle has no caption of its own: its first block is its line.
    let before = match &html.caption {
        Some((data, text)) if !names.is_toggle(node) => {
            let text = escape(&text_of(text, node)?);
            [&crate::util::units("<div ")[..], data, &crate::util::units("=\"\">"), &text]
                .into_iter()
                .chain([&crate::util::units("</div>")[..]])
                .collect::<Vec<_>>()
                .concat()
        }
        _ => Vec::new(),
    };
    Ok(Some(Tag {
        tag: html.tag.clone(),
        attrs: written(html, node, names),
        before,
        inside: html.content.clone(),
        text: match &html.text {
            Some(text) => text_of(text, node)?,
            None => node.text_content()?.into(),
        },
    }))
}
