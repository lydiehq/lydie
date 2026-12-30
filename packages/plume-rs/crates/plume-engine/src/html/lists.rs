//! Lists that arrive as something else: Word writes each item as a paragraph with its level in the
//! style, Word on the web as a list of its own with the level in an attribute. Both become nested
//! lists before the reader sees them.

use std::sync::{Arc, LazyLock};

use plume_model::{Str, Value, number_to_string};
use regress::Regex;

use super::parse::{Element, HtmlNode, ascii};
use crate::util::{is_match, regex_any_case, to_number, trim};

struct Item {
    level: f64,
    ordered: bool,
    start: Option<f64>,
    children: Vec<HtmlNode>,
}

pub fn is_blank(node: &HtmlNode) -> bool {
    node.text().is_some_and(|text| trim(text).is_empty())
}

/// What is written in a node, without its breaks.
pub fn text_in(node: &HtmlNode, out: &mut Vec<u16>) {
    match node {
        HtmlNode::Text(text) => out.extend_from_slice(text),
        HtmlNode::Element(element) => element.children.iter().for_each(|child| text_in(child, out)),
    }
}

/// `Number(text)`, for an attribute that is not there too.
pub fn number(text: Option<&Str>) -> f64 {
    text.map_or(f64::NAN, |text| to_number(&Value::Str(text.clone())))
}

pub fn whole(number: f64) -> Option<f64> {
    (number.is_finite() && number.fract() == 0.0).then_some(number)
}

/// A list being made: its items' children, joined up when it closes.
struct Open {
    level: f64,
    tag: &'static str,
    start: Option<f64>,
    items: Vec<Vec<HtmlNode>>,
}

fn nested(items: Vec<Item>) -> Vec<HtmlNode> {
    let mut roots = Vec::new();
    // The open list of each level, outermost first.
    let mut open: Vec<Open> = Vec::new();
    let close = |open: &mut Vec<Open>, roots: &mut Vec<HtmlNode>| {
        let Some(done) = open.pop() else { return };
        let items = done.items.into_iter();
        let items = items.map(|item| HtmlNode::Element(Arc::new(Element::new("li", item))));
        let mut list = Element::new(done.tag, items.collect());
        if let Some(start) = done.start.filter(|start| *start != 1.0) {
            list.attrs.push(("start".into(), number_to_string(start).as_str().into()));
        }
        let list = HtmlNode::Element(Arc::new(list));
        match open.last_mut().and_then(|outer| outer.items.last_mut()) {
            Some(item) => item.push(list),
            None => roots.push(list),
        }
    };
    for Item { level, ordered, start, children } in items {
        while open.last().is_some_and(|top| top.level > level) {
            close(&mut open, &mut roots);
        }
        let tag = if ordered { "ol" } else { "ul" };
        let top = open.last();
        if top.is_none_or(|top| top.level < level || top.tag != tag) {
            if top.is_some_and(|top| top.level == level) {
                close(&mut open, &mut roots);
            }
            open.push(Open { level, tag, start, items: Vec::new() });
        }
        if let Some(top) = open.last_mut() {
            top.items.push(children);
        }
    }
    while !open.is_empty() {
        close(&mut open, &mut roots);
    }
    roots
}

fn style(element: &Element) -> &[u16] {
    element.attr("style").map_or(&[], |style| style)
}

fn strip(nodes: &[HtmlNode], marker: &mut Vec<u16>) -> Vec<HtmlNode> {
    static MARKER: LazyLock<Regex> = LazyLock::new(|| regex_any_case(r"mso-list:\s*ignore"));
    let mut out = Vec::new();
    for child in nodes {
        let Some(element) = child.element() else {
            out.push(child.clone());
            continue;
        };
        if is_match(&MARKER, style(element)) {
            let mut text = Vec::new();
            text_in(child, &mut text);
            marker.extend_from_slice(trim(&text));
            continue;
        }
        out.push(HtmlNode::Element(Arc::new(Element {
            tag: element.tag.clone(),
            attrs: element.attrs.clone(),
            children: strip(&element.children, marker),
        })));
    }
    out
}

/// `/^\(?(\d+|[a-z]{1,5})[.)]/i`: what is before the dot.
fn numbered(marker: &[u16]) -> Option<String> {
    let marker = marker.strip_prefix(&[u16::from(b'(')]).unwrap_or(marker);
    let chars = || marker.iter().map(|unit| ascii(*unit));
    let digits: String = chars().take_while(char::is_ascii_digit).collect();
    let letters: String = chars().take_while(char::is_ascii_alphabetic).collect();
    let word = if digits.is_empty() { letters } else { digits };
    let fits = word.starts_with(|c: char| c.is_ascii_digit()) || (1..=5).contains(&word.len());
    let ends = chars().nth(word.len()).is_some_and(|char| matches!(char, '.' | ')'));
    (fits && ends).then_some(word)
}

fn word_item(node: &HtmlNode) -> Option<Item> {
    static LEVEL: LazyLock<Regex> = LazyLock::new(|| regex_any_case(r"mso-list:[^;]*\blevel(\d+)"));
    let element = node.element()?;
    let is_heading = |tag: &str| {
        tag.strip_prefix('h').is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
    };
    if !element.is(&["p", "div"]) && !is_heading(&element.tag) {
        return None;
    }
    let style = style(element);
    let level = LEVEL.find_from_ucs2(style, 0).next()?.group(1)?;
    let mut marker = Vec::new();
    let children = strip(&element.children, &mut marker);
    let word = numbered(&marker);
    let digits = word.as_ref().filter(|word| word.starts_with(|c: char| c.is_ascii_digit()));
    Some(Item {
        level: to_number(&Value::Str(style[level].into())),
        ordered: word.is_some(),
        start: digits.and_then(|digits| digits.parse().ok()),
        children,
    })
}

fn web_items(node: &HtmlNode) -> Option<Vec<Item>> {
    let element = node.element()?;
    if element.tag == "div" {
        let mut held = element.children.iter().filter(|child| !is_blank(child));
        let only = held.next()?;
        return if held.next().is_some() { None } else { web_items(only) };
    }
    if !element.is(&["ul", "ol"]) {
        return None;
    }
    let mut items = Vec::new();
    for child in element.children.iter().filter(|child| !is_blank(child)) {
        let child = child.element()?;
        let level = number(child.attr("data-aria-level"));
        if level.is_nan() || level == 0.0 {
            return None;
        }
        items.push(Item {
            level,
            ordered: element.tag == "ol",
            start: whole(number(element.attr("start"))),
            children: child.children.clone(),
        });
    }
    (!items.is_empty()).then_some(items)
}

/// The element with those lists made; none when it has none.
pub fn with_lists(element: &Element) -> Option<Element> {
    let mut out = Vec::new();
    let mut items = Vec::new();
    let mut changed = false;
    for node in &element.children {
        let found = word_item(node).map(|item| vec![item]).or_else(|| web_items(node));
        if let Some(found) = found {
            items.extend(found);
            changed = true;
            continue;
        }
        if !items.is_empty() && is_blank(node) {
            continue;
        }
        out.extend(nested(std::mem::take(&mut items)));
        match node.element().and_then(|inner| with_lists(inner)) {
            Some(inner) => {
                changed = true;
                out.push(HtmlNode::Element(Arc::new(inner)));
            }
            None => out.push(node.clone()),
        }
    }
    out.extend(nested(items));
    let Element { tag, attrs, .. } = element;
    changed.then(|| Element { tag: tag.clone(), attrs: attrs.clone(), children: out })
}
