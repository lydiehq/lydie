//! A definition's data bound to a schema and the registry.

use std::sync::Arc;

use plume_model::{Error, MarkType, NodeType, Object, Result, Schema, Str, Value};
use regress::Regex;

use super::registry::{self, ALWAYS, EVENTS, Entry, Kind, PASTE, RULES, STEPS, TEXTS, VIEWS};
use super::values::TextValue;
use super::{Issue, issue};
use crate::names::{Cx, MARK_ROLES, NODE_ROLES, Names, NodeRole};

#[derive(Clone, Default)]
pub struct LoadOptions {
    /// A schema the app has already, instead of the document's. What the definition says of nodes
    /// and marks it lacks is then left out rather than refused.
    pub schema: Option<Schema>,
}

/// A built-in's parameters as the definition has them, nodes and marks as their types.
#[derive(Clone, Debug)]
enum Param {
    Node(NodeType),
    Mark(MarkType),
    Text(Str),
    Bool(bool),
    Integer(i64),
    /// Read for each run, with the node they are attributes of.
    Attributes(Vec<(Str, Value)>, Option<NodeType>),
    Value(Value, Option<NodeType>),
}

#[derive(Clone, Debug, Default)]
pub struct Params(Vec<(&'static str, Param)>);

impl Params {
    fn get(&self, name: &str) -> Option<&Param> {
        self.0.iter().find(|(own, _)| *own == name).map(|(_, param)| param)
    }

    pub fn node(&self, name: &'static str) -> Result<NodeType> {
        self.maybe_node(name).ok_or_else(|| Error::missing(name))
    }

    fn maybe_node(&self, name: &str) -> Option<NodeType> {
        if let Some(Param::Node(node)) = self.get(name) { Some(*node) } else { None }
    }

    pub fn mark(&self, name: &'static str) -> Result<MarkType> {
        self.maybe_mark(name).ok_or_else(|| Error::missing(name))
    }

    pub fn maybe_mark(&self, name: &str) -> Option<MarkType> {
        if let Some(Param::Mark(mark)) = self.get(name) { Some(*mark) } else { None }
    }

    pub fn text(&self, name: &str) -> Option<&Str> {
        if let Some(Param::Text(text)) = self.get(name) { Some(text) } else { None }
    }

    /// Whether a word is this one.
    pub fn is(&self, name: &str, word: &str) -> bool {
        self.text(name).is_some_and(|text| text.is(word))
    }

    pub fn flag(&self, name: &str) -> bool {
        matches!(self.get(name), Some(Param::Bool(true)))
    }

    pub fn integer(&self, name: &str) -> Option<i64> {
        if let Some(Param::Integer(number)) = self.get(name) { Some(*number) } else { None }
    }

    #[allow(clippy::type_complexity)]
    pub fn attributes(&self) -> Option<(&[(Str, Value)], Option<NodeType>)> {
        match self.get("attributes") {
            Some(Param::Attributes(each, node)) => Some((each, *node)),
            _ => None,
        }
    }

    pub fn value(&self, name: &str) -> Option<(&Value, Option<NodeType>)> {
        if let Some(Param::Value(value, node)) = self.get(name) {
            Some((value, *node))
        } else {
            None
        }
    }
}

#[derive(Clone, Debug)]
pub struct Step {
    pub name: &'static str,
    pub params: Params,
    /// Where it is in the definition.
    pub path: String,
}

pub type Chain = Arc<Vec<Step>>;

pub struct Rule {
    pub name: Str,
    pub kind: &'static str,
    pub pattern: Regex,
    pub params: Params,
}

#[derive(Clone)]
pub struct Key {
    pub key: Str,
    /// On an Apple keyboard only, or on others only.
    pub apple: Option<bool>,
    pub chain: Chain,
}

#[derive(Clone, Debug)]
pub enum View {
    Rule,
    Icon(Str),
    Text { text: TextValue, style: Value },
    Pill { text: TextValue, tone: Value },
    Image { src: TextValue, alt: Option<TextValue> },
    Component { name: Str, fallback: Box<View> },
    Table,
    FileEmbed,
}

#[derive(Clone, Debug)]
pub enum Marker {
    Bullet,
    Checkbox(Str),
    Number(Str),
}

#[derive(Clone, Debug)]
pub enum Fill {
    Word(Str),
    By { attr: Str, map: Arc<Object>, or: Str },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GridPart {
    Grid,
    Row,
    Cell,
}

#[derive(Clone, Debug, Default)]
pub struct Style {
    pub indent: Option<Value>,
    pub markers: Vec<(Option<Str>, Marker)>,
    pub bar: bool,
    pub fill: Option<Fill>,
    pub title: Option<TextValue>,
    pub column: Option<Str>,
    pub table: Option<GridPart>,
}

#[derive(Clone, Debug)]
pub enum BlockKind {
    Text { placeholder: Option<TextValue> },
    Container { style: Option<Style>, folds: bool },
    Atom { view: View, label: TextValue },
}

#[derive(Clone, Debug)]
pub struct BlockDef {
    pub kind: BlockKind,
    /// By the event's name, the built-in and its attribute.
    pub on: Vec<(Str, &'static str, Option<Str>)>,
}

/// The block whose text is coloured, and its attribute that names the language.
#[derive(Clone, Debug)]
pub struct Syntax {
    pub node: NodeType,
    pub language: Option<Str>,
}

/// A definition as what a session takes.
pub struct Preset {
    pub names: Cx,
    blocks: Vec<(NodeType, BlockDef)>,
    pub line_break: Option<NodeType>,
    pub commands: Vec<(Str, Chain)>,
    pub keys: Vec<Key>,
    pub track: Vec<Str>,
    pub rules: Vec<Rule>,
    pub always: Vec<&'static str>,
    pub paste: Vec<&'static str>,
    pub syntax: Option<Syntax>,
}

impl Preset {
    pub fn block(&self, node_type: NodeType) -> Option<&BlockDef> {
        self.blocks.iter().find(|(own, _)| *own == node_type).map(|(_, block)| block)
    }

    pub fn command(&self, name: &[u16]) -> Option<&Chain> {
        self.commands.iter().find(|(own, _)| **own == *name).map(|(_, chain)| chain)
    }
}

/// Something that names what the schema lacks: a problem, or, on a schema the app gave, a reason to
/// leave it out.
struct Lacking {
    path: String,
    message: String,
}

type Found<T> = std::result::Result<T, Lacking>;

fn lacking<T>(path: impl Into<String>, message: String) -> Found<T> {
    Err(Lacking { path: path.into(), message })
}

fn show(value: &Value) -> String {
    if value.is_undefined() { "nothing".into() } else { value.to_json() }
}

fn entries(value: &Value) -> impl Iterator<Item = (&Str, &Value)> {
    value
        .as_object()
        .into_iter()
        .flat_map(|object| object.iter())
        .map(|(name, value)| (name, value))
}

fn items(value: &Value) -> &[Value] {
    value.as_array().unwrap_or_default()
}

fn text_or(value: &Value) -> Str {
    value.as_str().cloned().unwrap_or_else(|| "".into())
}

struct Loader {
    schema: Schema,
    names: Cx,
    /// On a schema the app gave.
    lenient: bool,
    issues: Vec<Issue>,
}

impl Loader {
    fn issue(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.issues.push(issue(path, message));
    }

    fn attempt<T>(&mut self, made: Found<T>) -> Option<T> {
        match made {
            Ok(made) => Some(made),
            Err(Lacking { path, message }) => {
                if !self.lenient {
                    self.issue(path, message);
                }
                None
            }
        }
    }

    fn node(&self, name: &Value, path: &str) -> Found<NodeType> {
        let found = name.as_str().and_then(|name| self.schema.node_type_units(name).ok());
        found.map_or_else(|| lacking(path, format!("the schema has no node {}", show(name))), Ok)
    }

    fn mark(&self, name: &Value, path: &str) -> Found<MarkType> {
        let found = name.as_str().and_then(|name| self.schema.mark_type_units(name));
        found.map_or_else(|| lacking(path, format!("the schema has no mark {}", show(name))), Ok)
    }

    fn attribute(&self, node: &Str, name: &Value, path: impl Into<String>) -> Found<()> {
        let node_type = self.schema.node_type_units(node).ok();
        let attrs = node_type.map(|node_type| node_type.spec().get("attrs"));
        let has = |attrs: &Value| {
            let own = attrs.as_object().zip(name.as_str());
            own.is_some_and(|(attrs, name)| attrs.get(name).is_some())
        };
        if attrs.is_some_and(has) {
            return Ok(());
        }
        lacking(path, format!("{} has no attribute {}", node.to_string_lossy(), show(name)))
    }

    /// A built-in's parameters. `head` are the members that are no parameters, the first the one
    /// that names it.
    fn params(&mut self, given: &Value, entry: &Entry, path: &str, head: &[&str]) -> Found<Params> {
        let named = show(given.get(head[0]));
        let mut out = Params::default();
        let node_name = entry
            .params
            .iter()
            .find(|param| param.kind == Kind::Node && !given.get(param.name).is_undefined());
        let node_name = node_name.map(|param| given.get(param.name).to_js_string());
        let of = node_name.as_ref().and_then(|name| self.schema.node_type_units(name).ok());
        for param in entry.params {
            let at = format!("{path}.{}", param.name);
            let value = given.get(param.name);
            if value.is_undefined() {
                if !param.optional {
                    self.issue(at, format!("{named} needs it"));
                }
                continue;
            }
            let mut wrong = |wanted: &str| {
                self.issues.push(issue(at.clone(), format!("{} is not {wanted}", show(value))));
            };
            let made = match param.kind {
                Kind::Words(words) => match value.as_str() {
                    Some(text) if words.iter().any(|word| text.is(word)) => {
                        Param::Text(text.clone())
                    }
                    _ => {
                        wrong(&format!("one of {}", words.join(", ")));
                        continue;
                    }
                },
                Kind::Node => Param::Node(self.node(value, &at)?),
                Kind::Mark => Param::Mark(self.mark(value, &at)?),
                Kind::Attribute => {
                    if value.as_str().is_none() {
                        wrong("the name of an attribute");
                    } else if let Some(node) = &node_name {
                        self.attribute(node, value, at)?;
                    }
                    Param::Text(text_or(value))
                }
                Kind::Boolean => {
                    if !matches!(value, Value::Bool(_)) {
                        wrong("true or false");
                    }
                    Param::Bool(value.truthy())
                }
                Kind::Integer => {
                    if value.as_int().is_none() {
                        wrong("an integer");
                    }
                    Param::Integer(value.as_int().unwrap_or_default())
                }
                Kind::Text => {
                    if value.as_str().is_none() {
                        wrong("a text");
                    }
                    Param::Text(text_or(value))
                }
                Kind::Attributes => {
                    if value.as_object().is_none() {
                        wrong("an object of attributes");
                        continue;
                    }
                    for (name, _) in entries(value) {
                        if let Some(node) = &node_name {
                            let at = format!("{at}.{}", name.to_string_lossy());
                            self.attribute(node, &name.clone().into(), at)?;
                        }
                    }
                    let each = entries(value).map(|(name, value)| (name.clone(), value.clone()));
                    Param::Attributes(each.collect(), of)
                }
                Kind::Value => Param::Value(value.clone(), of),
            };
            out.0.push((param.name, made));
        }
        for (name, _) in entries(given) {
            let known = head.iter().any(|own| name.is(own))
                || entry.params.iter().any(|param| name.is(param.name));
            if !known {
                let at = format!("{path}.{}", name.to_string_lossy());
                self.issue(at, format!("{named} takes no such parameter"));
            }
        }
        Ok(out)
    }

    fn step(&mut self, given: &Value, path: String) -> Option<Step> {
        let name = given.get("do");
        let Some(entry) = registry::find(STEPS, name) else {
            self.issue(
                format!("{path}.do"),
                format!("there is no built-in command {}", show(name)),
            );
            return None;
        };
        let params = self.params(given, entry, &path, &["do"]);
        let params = self.attempt(params)?;
        let unfilled = entry.needs.iter().find(|role| self.names.node(**role).is_none());
        if let Some(role) = unfilled {
            if !self.lenient {
                self.issue(path, format!("{} needs the role \"{}\"", entry.name, role.name()));
            }
            return None;
        }
        Some(Step { name: entry.name, params, path })
    }

    fn chain(&mut self, given: &Value, path: &str) -> Chain {
        let steps = items(given).iter().enumerate();
        Arc::new(steps.filter_map(|(i, each)| self.step(each, format!("{path}[{i}]"))).collect())
    }

    fn rule(&mut self, given: &Value, path: &str) -> Option<Rule> {
        let kind = given.get("kind");
        let Some(entry) = registry::find(RULES, kind) else {
            self.issue(format!("{path}.kind"), format!("there is no built-in rule {}", show(kind)));
            return None;
        };
        let source = text_or(given.get("match"));
        let units = source.iter().map(|unit| u32::from(*unit));
        let pattern = match Regex::from_unicode(units, regress::Flags::default()) {
            Ok(pattern) => pattern,
            Err(error) => {
                self.issue(format!("{path}.match"), error.text);
                return None;
            }
        };
        if source.last() != Some(&u16::from(b'$')) {
            self.issue(format!("{path}.match"), "a rule's pattern ends in $");
        }
        let params = self.params(given, entry, path, &["kind", "name", "match"]);
        let params = self.attempt(params)?;
        Some(Rule { name: text_or(given.get("name")), kind: entry.name, pattern, params })
    }

    fn text(&mut self, value: &Value, node: &Str, path: &str) -> Found<TextValue> {
        if let Some(text) = value.as_str() {
            return Ok(TextValue::Text(text.clone()));
        }
        if !value.get("content").is_undefined() {
            return Ok(TextValue::Content);
        }
        let join = value.get("join");
        if !join.is_undefined() {
            let parts = items(join).iter().enumerate();
            let parts = parts.map(|(i, part)| self.text(part, node, &format!("{path}.join[{i}]")));
            return Ok(TextValue::Join(parts.collect::<Found<_>>()?));
        }
        let builtin = value.get("builtin");
        let of = value.get("attr");
        if builtin.is_undefined() {
            self.attribute(node, of, format!("{path}.attr"))?;
        } else if !TEXTS.iter().any(|own| builtin.as_str().is_some_and(|name| name.is(own))) {
            let message = format!("there is no built-in text {}", show(builtin));
            self.issue(format!("{path}.builtin"), message);
        } else if builtin.as_str().is_some_and(|name| name.is("imageAlt")) {
            self.attribute(node, of, format!("{path}.attr"))?;
        }
        let or = value.get("or");
        let or = match or {
            Value::Undefined => None,
            or => Some(Box::new(self.text(or, node, &format!("{path}.or"))?)),
        };
        Ok(match builtin.as_str() {
            Some(name) => TextValue::Builtin { name: name.clone(), attr: text_or(of), or },
            None => {
                let capitalised = value.get("as").truthy();
                TextValue::Attr { name: text_or(of), capitalised, or }
            }
        })
    }

    fn view(&mut self, view: &Value, name: &Str, path: &str) -> Found<View> {
        let builtin = view.get("builtin");
        if !builtin.is_undefined() {
            let known = |own: &str| builtin.as_str().is_some_and(|name| name.is(own));
            if !VIEWS.iter().any(|own| known(own)) {
                let message = format!("there is no built-in view {}", show(builtin));
                self.issue(format!("{path}.builtin"), message);
            }
            return Ok(if known("table") { View::Table } else { View::FileEmbed });
        }
        let kind = text_or(view.get("kind")).to_string_lossy();
        Ok(match kind.as_str() {
            "icon" => View::Icon(text_or(view.get("name"))),
            "text" => View::Text {
                text: self.text(view.get("text"), name, &format!("{path}.text"))?,
                style: view.get("style").clone(),
            },
            "pill" => View::Pill {
                text: self.text(view.get("text"), name, &format!("{path}.text"))?,
                tone: view.get("tone").clone(),
            },
            "image" => {
                let src = self.text(view.get("src"), name, &format!("{path}.src"))?;
                let alt = view.get("alt");
                let alt = (!alt.is_undefined())
                    .then(|| self.text(alt, name, &format!("{path}.alt")))
                    .transpose()?;
                View::Image { src, alt }
            }
            "component" => View::Component {
                name: text_or(view.get("name")),
                fallback: Box::new(self.view(
                    view.get("fallback"),
                    name,
                    &format!("{path}.fallback"),
                )?),
            },
            _ => View::Rule,
        })
    }

    fn style(&mut self, style: &Value, name: &Str, path: &str) -> Found<Style> {
        let title = style.get("title");
        let title = (!title.is_undefined())
            .then(|| self.text(title, name, &format!("{path}.title")))
            .transpose()?;
        let column = style.get("column");
        let column = column.truthy().then(|| column.get("width"));
        if let Some(width) = column {
            self.attribute(name, width, format!("{path}.column.width"))?;
        }
        let fill = style.get("fill");
        if fill.as_object().is_some() {
            self.attribute(name, fill.get("attr"), format!("{path}.fill.attr"))?;
        }
        let mut markers = Vec::new();
        for (i, each) in items(style.get("marker")).iter().enumerate() {
            let place = each.get("in").as_str();
            let kind = text_or(each.get("kind"));
            markers.push((
                place.cloned(),
                if kind.is("checkbox") {
                    let checked = each.get("checked");
                    self.attribute(name, checked, format!("{path}.marker[{i}].checked"))?;
                    Marker::Checkbox(text_or(checked))
                } else if kind.is("number") {
                    let from = each.get("from");
                    if let Some(list) = place.filter(|n| self.schema.node_type_units(n).is_ok()) {
                        self.attribute(list, from, format!("{path}.marker[{i}].from"))?;
                    }
                    Marker::Number(text_or(from))
                } else {
                    Marker::Bullet
                },
            ));
        }
        let table = style.get("table").as_str();
        Ok(Style {
            indent: (!style.get("indent").is_undefined()).then(|| style.get("indent").clone()),
            markers,
            bar: style.get("bar").truthy(),
            fill: match fill {
                Value::Str(word) => Some(Fill::Word(word.clone())),
                Value::Object(_) => Some(Fill::By {
                    attr: text_or(fill.get("attr")),
                    map: super::values::args_of(fill.get("map")),
                    or: text_or(fill.get("else")),
                }),
                _ => None,
            },
            title,
            column: column.map(text_or),
            table: table.map(|part| {
                if part.is("grid") {
                    GridPart::Grid
                } else if part.is("row") {
                    GridPart::Row
                } else {
                    GridPart::Cell
                }
            }),
        })
    }

    fn block(&mut self, name: &Str, block: &Value, path: &str) -> Found<(NodeType, BlockDef)> {
        let node_type = self.node(&name.clone().into(), path)?;
        let mut on = Vec::new();
        for (event, given) in entries(block.get("on")) {
            let at = format!("{path}.on.{}", event.to_string_lossy());
            let builtin = given.get("do");
            let Some(entry) = registry::find(EVENTS, builtin) else {
                let message = format!("there is no built-in event {}", show(builtin));
                self.issue(format!("{at}.do"), message);
                continue;
            };
            let params = self.params(given, entry, &at, &["do"])?;
            let attribute = params.text("attribute").cloned();
            if let Some(attribute) = &attribute {
                self.attribute(name, &attribute.clone().into(), format!("{at}.attribute"))?;
            }
            on.push((event.clone(), entry.name, attribute));
        }
        if block.get("html").truthy() {
            self.html(block.get("html"), name, &format!("{path}.html"))?;
        }
        let tier = text_or(block.get("tier"));
        let kind = if tier.is("text") {
            let placeholder = block.get("placeholder");
            let placeholder = (!placeholder.is_undefined())
                .then(|| self.text(placeholder, name, &format!("{path}.placeholder")))
                .transpose()?;
            BlockKind::Text { placeholder }
        } else if tier.is("atom") {
            let label = self.text(block.get("label"), name, &format!("{path}.label"))?;
            let view = self.view(block.get("view"), name, &format!("{path}.view"))?;
            BlockKind::Atom { view, label }
        } else {
            let fold = block.get("fold");
            if fold.truthy() {
                self.attribute(name, fold.get("attribute"), format!("{path}.fold.attribute"))?;
                let line = fold.get("line");
                if line.truthy() {
                    let at = format!("{path}.fold.line.attribute");
                    self.attribute(name, line.get("attribute"), at)?;
                }
            }
            let style = block.get("style");
            let style = style
                .truthy()
                .then(|| self.style(style, name, &format!("{path}.style")))
                .transpose()?;
            BlockKind::Container { style, folds: fold.truthy() }
        };
        Ok((node_type, BlockDef { kind, on }))
    }

    fn html(&mut self, html: &Value, node: &Str, path: &str) -> Found<()> {
        let all = items(html.get("attributes"));
        for (i, each) in all.iter().enumerate() {
            let name = each.get("attribute");
            let at = format!("{path}.attributes[{i}].attribute");
            self.attribute(node, name, at.clone())?;
            if all[..i].iter().any(|other| other.get("attribute").as_str() == name.as_str()) {
                self.issue(at, format!("{} is there twice", text_or(name).to_string_lossy()));
            }
        }
        if !html.get("textAttribute").is_undefined() {
            self.attribute(node, html.get("textAttribute"), format!("{path}.textAttribute"))?;
        }
        if !html.get("text").is_undefined() {
            self.text(html.get("text"), node, &format!("{path}.text"))?;
        }
        if html.get("caption").truthy() {
            self.text(html.get("caption").get("text"), node, &format!("{path}.caption.text"))?;
        }
        Ok(())
    }

    fn load(&mut self, definition: &Value) -> Preset {
        let roles = definition.get("roles");
        for (role, name) in entries(roles) {
            let path = format!("roles.{}", role.to_string_lossy());
            let node = NODE_ROLES.iter().any(|(_, own)| role.is(own));
            let known = if node {
                self.node(name, "").is_ok()
            } else if MARK_ROLES.iter().any(|(_, own)| role.is(own)) {
                self.mark(name, "").is_ok()
            } else {
                self.issue(path, "there is no such role");
                continue;
            };
            if !known && !self.lenient {
                let kind = if node { "node" } else { "mark" };
                self.issue(path, format!("the schema has no {kind} {}", show(name)));
            }
        }
        let blocks = definition.get("blocks");
        let toggle = definition.get("toggle");
        if toggle.truthy() {
            let node = text_or(toggle.get("node"));
            let block = blocks.as_object().and_then(|blocks| blocks.get(&node));
            let folds = block.is_some_and(|block| {
                block.get("tier").as_str().is_some_and(|tier| tier.is("container"))
                    && block.get("fold").truthy()
            });
            if !folds {
                let message = format!("{} is no container with a fold", show(toggle.get("node")));
                self.issue("toggle.node", message);
            }
            let known = entries(toggle.get("attributes")).try_for_each(|(name, _)| {
                let path = format!("toggle.attributes.{}", name.to_string_lossy());
                self.attribute(&node, &name.clone().into(), path)
            });
            self.attempt(known);
        }

        let mut made = Vec::new();
        for (name, block) in entries(blocks) {
            let block = self.block(name, block, &format!("blocks.{}", name.to_string_lossy()));
            made.extend(self.attempt(block));
        }

        let chains = definition.get("commands");
        let mut commands = Vec::new();
        for (name, chain) in entries(chains) {
            let path = format!("commands.{}", name.to_string_lossy());
            commands.push((name.clone(), self.chain(chain, &path)));
        }

        let mut keys = Vec::new();
        let mut bound: Vec<(bool, Str)> = Vec::new();
        for (i, each) in items(definition.get("keys")).iter().enumerate() {
            let chain = self.chain(each.get("do"), &format!("keys[{i}].do"));
            let key = text_or(each.get("key"));
            let apple = each.get("only").as_str().map(|only| only.is("apple"));
            for board in [true, false] {
                if apple.is_some_and(|apple| apple != board) {
                    continue;
                }
                if bound.contains(&(board, key.clone())) {
                    let message = format!("{} is bound already", key.to_string_lossy());
                    self.issue(format!("keys[{i}].key"), message);
                }
                bound.push((board, key.clone()));
            }
            keys.push(Key { key, apple, chain });
        }

        let all = items(definition.get("rules"));
        for (i, each) in all.iter().enumerate() {
            let name = each.get("name");
            if all[..i].iter().any(|other| other.get("name").as_str() == name.as_str()) {
                let message = format!("there is a rule {} already", show(name));
                self.issue(format!("rules[{i}].name"), message);
            }
        }
        let rules = all.iter().enumerate();
        let rules = rules.filter_map(|(i, each)| self.rule(each, &format!("rules[{i}]"))).collect();

        let track: Vec<Str> = items(definition.get("track")).iter().map(text_or).collect();
        for (i, name) in track.iter().enumerate() {
            if chains.as_object().is_none_or(|chains| chains.get(name).is_none()) {
                let message = format!("there is no command {}", show(&name.clone().into()));
                self.issue(format!("track[{i}]"), message);
            }
        }
        let always = self.built_ins(definition.get("always"), "always", ALWAYS);
        let paste = self.built_ins(definition.get("paste"), "paste", PASTE);

        let mut syntax = None;
        for (i, each) in items(definition.get("decorations")).iter().enumerate() {
            let path = format!("decorations[{i}]");
            let group = text_or(each.get("group"));
            let engine = group.is("find") || group.is("placeholder");
            if engine != each.get("by").as_str().is_some_and(|by| by.is("engine")) {
                let whose = if engine { "engine" } else { "host" };
                let message = format!("{} is the {whose}'s", show(each.get("group")));
                self.issue(format!("{path}.by"), message);
            }
            if !group.is("syntax") || each.get("node").is_undefined() {
                continue;
            }
            let found = self.syntax(each, &path);
            syntax = self.attempt(found).or(syntax);
        }
        Preset {
            names: self.names.clone(),
            blocks: made,
            line_break: self.names.node(NodeRole::LineBreak),
            commands,
            keys,
            track,
            rules,
            always,
            paste,
            syntax,
        }
    }

    fn syntax(&self, given: &Value, path: &str) -> Found<Syntax> {
        let node = self.node(given.get("node"), &format!("{path}.node"))?;
        let language = given.get("language");
        if !language.is_undefined() {
            self.attribute(node.name(), language, format!("{path}.language"))?;
        }
        Ok(Syntax { node, language: language.as_str().cloned() })
    }

    fn built_ins(
        &mut self,
        given: &Value,
        path: &str,
        table: &'static [&'static str],
    ) -> Vec<&'static str> {
        let mut out = Vec::new();
        for (i, name) in items(given).iter().enumerate() {
            let known = |own: &&&str| name.as_str().is_some_and(|name| name.is(own));
            match table.iter().find(known) {
                Some(own) => out.push(*own),
                None => {
                    self.issue(
                        format!("{path}[{i}]"),
                        format!("there is no built-in {}", show(name)),
                    );
                }
            }
        }
        out
    }
}

pub fn load(definition: &Value, options: &LoadOptions) -> std::result::Result<Preset, Vec<Issue>> {
    if definition.get("plume").as_int() != Some(1) {
        let message = format!("this engine reads version 1, not {}", show(definition.get("plume")));
        return Err(vec![issue("plume", message)]);
    }
    let schema = match options.schema {
        Some(schema) => schema,
        None => {
            let own = definition.get("schema");
            let mut twice = Vec::new();
            let mut seen: Vec<&Str> = Vec::new();
            for part in ["nodes", "marks"] {
                for (i, spec) in items(own.get(part)).iter().enumerate() {
                    let Some(name) = spec.get("name").as_str() else { continue };
                    if seen.contains(&name) {
                        let message = format!("{} is there twice", show(spec.get("name")));
                        twice.push(issue(format!("schema.{part}[{i}].name"), message));
                    }
                    seen.push(name);
                }
            }
            if !twice.is_empty() {
                return Err(twice);
            }
            schema_from(own).map_err(|error| vec![issue("schema", error.message())])?
        }
    };
    let names = Arc::new(Names::new(schema, definition));
    let lenient = options.schema.is_some();
    let mut loader = Loader { schema, names, lenient, issues: Vec::new() };
    let preset = loader.load(definition);
    if loader.issues.is_empty() { Ok(preset) } else { Err(loader.issues) }
}

/// ProseMirror's schema from a definition's, whose nodes and marks are lists.
pub fn schema_from(schema: &Value) -> Result<Schema> {
    let by_name = |specs: &Value| {
        let mut out = Object::new();
        for spec in items(specs) {
            let own = entries(spec).filter(|(name, _)| !name.is("name"));
            let own = own.map(|(name, value)| (name.clone(), value.clone())).collect();
            out.set(text_or(spec.get("name")), Object::from_entries(own).into_value());
        }
        out.into_value()
    };
    let nodes = by_name(schema.get("nodes"));
    let marks = by_name(schema.get("marks"));
    let top = schema.get("topNode").clone();
    Schema::new(&Value::object([("topNode", top), ("nodes", nodes), ("marks", marks)]))
}

trait IntoValue {
    fn into_value(self) -> Value;
}

impl IntoValue for Object {
    fn into_value(self) -> Value {
        Value::Object(Arc::new(self))
    }
}

/// The definition with its tables drawn as a grid of cells, whose paragraphs are blocks like any
/// other, instead of one object each: the cells' keys come ahead of the definition's own.
pub fn with_grid(definition: &Value) -> Value {
    let Some(whole) = definition.as_object() else { return definition.clone() };
    let role = |name: &str| definition.get("roles").get(name).as_str().cloned();
    let (Some(table), Some(row), Some(cell)) = (role("table"), role("tableRow"), role("tableCell"))
    else {
        return definition.clone();
    };
    let mut blocks = (*super::values::args_of(definition.get("blocks"))).clone();
    let mut container = |name: Str, part: &str| {
        let style = Value::object([("table", part.into())]);
        blocks.set(name, Value::object([("tier", "container".into()), ("style", style)]));
    };
    container(table, "grid");
    container(row, "row");
    container(cell, "cell");
    if let Some(header) = role("tableHeader") {
        container(header, "cell");
    }

    let step = |name: &str, direction: Option<&str>| match direction {
        Some(direction) => Value::object([("do", name.into()), ("direction", direction.into())]),
        None => Value::object([("do", name.into())]),
    };
    let mut keys = items(definition.get("keys")).to_vec();
    let mut before = |key: &str, first: Value| {
        let mut found = false;
        for each in
            keys.iter_mut().filter(|each| each.get("key").as_str().is_some_and(|k| k.is(key)))
        {
            let mut chain = vec![first.clone()];
            chain.extend_from_slice(items(each.get("do")));
            let Some(own) = each.as_object() else { continue };
            let mut own = (**own).clone();
            own.set("do".into(), chain.into());
            *each = own.into_value();
            found = true;
        }
        if !found {
            keys.push(Value::object([("key", key.into()), ("do", vec![first].into())]));
        }
    };
    before("Tab", step("nextCell", None));
    before("Shift-Tab", step("previousCell", None));
    before("Enter", step("lineBreakInCell", None));
    before("Enter", step("enterCells", None));
    before("Shift-Enter", step("enterCells", None));
    for key in ["Backspace", "Delete", "Mod-Backspace", "Mod-Delete"] {
        before(key, step("deleteCells", None));
    }
    for (arrow, direction) in [("Up", "up"), ("Down", "down"), ("Left", "left"), ("Right", "right")]
    {
        before(&format!("Arrow{arrow}"), step("arrowInTable", Some(direction)));
        before(&format!("Shift-Arrow{arrow}"), step("selectCells", Some(direction)));
    }
    let mut paste = vec!["cells".into()];
    paste.extend_from_slice(items(definition.get("paste")));
    let mut out = (**whole).clone();
    out.set("blocks".into(), blocks.into_value());
    out.set("keys".into(), keys.into());
    out.set("paste".into(), paste.into());
    out.into_value()
}
