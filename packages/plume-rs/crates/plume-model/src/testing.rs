//! Document builders, as prosemirror-test-builder has them: `doc!(p!("one<a>"))` is a document
//! and the position of the tag `a`. Bad input panics.

use std::collections::{BTreeMap, HashMap};
use std::ops::Deref;
use std::sync::{Arc, OnceLock};

use crate::{Fragment, Mark, MarkType, Marks, Node, NodeType, Object, Schema, Slice, Value};

pub type Tags = BTreeMap<String, i64>;

/// A node with the positions of the tags in it.
#[derive(Clone, Debug)]
pub struct Built {
    pub node: Node,
    pub tag: Tags,
}

impl Deref for Built {
    type Target = Node;
    fn deref(&self) -> &Node {
        &self.node
    }
}

impl From<Node> for Built {
    fn from(node: Node) -> Built {
        Built { node, tag: Tags::new() }
    }
}

impl Built {
    pub fn tag(&self, name: &str) -> i64 {
        self.maybe_tag(name).unwrap_or_else(|| panic!("Missing tag {name} on {:?}", self.node))
    }

    pub fn maybe_tag(&self, name: &str) -> Option<i64> {
        self.tag.get(name).copied()
    }

    /// The slice between the tags `a` and `b`, or the end without a `b`.
    pub fn tagged_slice(&self) -> Slice {
        let end = self.maybe_tag("b").unwrap_or(self.node.content().size());
        self.node.slice(self.maybe_tag("a").unwrap_or(0), end).unwrap()
    }
}

#[derive(Clone)]
pub enum Child {
    Text(&'static str),
    Node(Built),
    /// Nodes side by side, as a mark's builder gives them.
    Flat(Vec<Node>, Tags),
    Attrs(Value),
}

impl From<&'static str> for Child {
    fn from(text: &'static str) -> Child {
        Child::Text(text)
    }
}

impl From<Built> for Child {
    fn from(node: Built) -> Child {
        Child::Node(node)
    }
}

impl From<Node> for Child {
    fn from(node: Node) -> Child {
        Child::Node(node.into())
    }
}

impl From<Value> for Child {
    fn from(attrs: Value) -> Child {
        Child::Attrs(attrs)
    }
}

/// `"foo<a>bar"` as "foobar" and the tag at 3.
fn untagged(text: &str, start: i64, tag: &mut Tags) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('<') {
        let name = after.split_once('>').map(|(name, _)| name).unwrap_or_default();
        if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            out.push_str(before);
            out.push('<');
            rest = after;
            continue;
        }
        out.push_str(before);
        tag.insert(name.into(), start + out.encode_utf16().count() as i64);
        rest = &after[name.len() + 1..];
    }
    out.push_str(rest);
    out
}

fn flatten(schema: Schema, children: Vec<Child>, f: impl Fn(Node) -> Node) -> (Vec<Node>, Tags) {
    let mut nodes = Vec::new();
    let mut tag = Tags::new();
    let mut pos = 0;
    for child in children {
        match child {
            Child::Text(text) => {
                let text = untagged(text, pos, &mut tag);
                if !text.is_empty() {
                    let node = schema.text(text.as_str(), None).unwrap();
                    pos += node.node_size();
                    nodes.push(f(node));
                }
            }
            Child::Node(built) => {
                let inside = pos + i64::from(!built.is_text());
                tag.extend(built.tag.iter().map(|(name, at)| (name.clone(), at + inside)));
                pos += built.node_size();
                nodes.push(f(built.node));
            }
            Child::Flat(flat, tags) => {
                tag.extend(tags.into_iter().map(|(name, at)| (name, at + pos)));
                for node in flat {
                    pos += node.node_size();
                    nodes.push(f(node));
                }
            }
            Child::Attrs(_) => panic!("Attributes come first"),
        }
    }
    (nodes, tag)
}

fn take_attrs(attrs: &Value, children: &mut Vec<Child>) -> Value {
    let mut merged: Object = attrs.as_object().map(|attrs| (**attrs).clone()).unwrap_or_default();
    if let Some(Child::Attrs(own)) = children.first().cloned() {
        children.remove(0);
        for (key, value) in own.as_object().into_iter().flat_map(|own| own.iter()) {
            merged.set(key.clone(), value.clone());
        }
    }
    Value::Object(Arc::new(merged))
}

#[derive(Clone, Copy)]
enum Builder {
    Node(NodeType),
    Mark(MarkType),
}

/// Builders by name: every type of the schema, and short names for some with attributes.
pub struct Builders {
    pub schema: Schema,
    named: HashMap<String, (Builder, Value)>,
}

impl Builders {
    /// `names` are `(name, type, attributes)`.
    pub fn new(schema: Schema, names: &[(&str, &str, Value)]) -> Builders {
        let empty = Value::object([]);
        let mut named = HashMap::new();
        for node_type in schema.nodes() {
            let name = node_type.name_str().into();
            named.insert(name, (Builder::Node(*node_type), empty.clone()));
        }
        for mark_type in schema.marks() {
            let name = mark_type.name_str().into();
            named.insert(name, (Builder::Mark(*mark_type), empty.clone()));
        }
        for (name, type_name, attrs) in names {
            let builder = named[*type_name].0;
            named.insert((*name).into(), (builder, attrs.clone()));
        }
        Builders { schema, named }
    }

    pub fn node(&self, name: &str, mut children: Vec<Child>) -> Built {
        let (Builder::Node(node_type), attrs) = &self.named[name] else {
            panic!("{name} is a mark");
        };
        let attrs = take_attrs(attrs, &mut children);
        let (nodes, tag) = flatten(self.schema, children, |node| node);
        let node = node_type.create(&attrs, Some(Fragment::from_nodes(nodes)), None).unwrap();
        Built { node, tag }
    }

    pub fn mark(&self, name: &str, mut children: Vec<Child>) -> Child {
        let (Builder::Mark(mark_type), attrs) = &self.named[name] else {
            panic!("{name} is a node");
        };
        let mark = mark_type.create(&take_attrs(attrs, &mut children)).unwrap();
        let (nodes, tag) = flatten(self.schema, children, |node| {
            let marks = mark.add_to_set(node.marks());
            if marks.len() > node.marks().len() { node.mark(marks) } else { node }
        });
        Child::Flat(nodes, tag)
    }
}

const SCHEMA: &str = r#"{
  "nodes": {
    "doc": { "content": "block+" },
    "paragraph": { "content": "inline*", "group": "block" },
    "blockquote": { "content": "block+", "group": "block", "defining": true },
    "horizontal_rule": { "group": "block" },
    "heading": {
      "attrs": { "level": { "default": 1, "validate": "number" } },
      "content": "inline*",
      "group": "block",
      "defining": true
    },
    "code_block": {
      "content": "text*",
      "marks": "",
      "group": "block",
      "code": true,
      "defining": true
    },
    "text": { "group": "inline" },
    "image": {
      "inline": true,
      "attrs": {
        "src": { "validate": "string" },
        "alt": { "default": null, "validate": "string|null" },
        "title": { "default": null, "validate": "string|null" }
      },
      "group": "inline",
      "draggable": true
    },
    "hard_break": { "inline": true, "group": "inline", "selectable": false },
    "ordered_list": {
      "attrs": { "order": { "default": 1, "validate": "number" } },
      "content": "list_item+",
      "group": "block"
    },
    "bullet_list": { "content": "list_item+", "group": "block" },
    "list_item": { "defining": true, "content": "paragraph block*" }
  },
  "marks": {
    "link": {
      "attrs": {
        "href": { "validate": "string" },
        "title": { "default": null, "validate": "string|null" }
      },
      "inclusive": false
    },
    "em": {},
    "strong": {},
    "code": { "code": true }
  }
}"#;

/// The spec of `schema()`, to change for a schema of one's own.
pub fn schema_spec() -> Value {
    Value::parse(SCHEMA).unwrap()
}

/// prosemirror-test-builder's schema: prosemirror-schema-basic with the list nodes.
pub fn schema() -> Schema {
    builders().schema
}

pub fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

pub fn builders() -> &'static Builders {
    static BUILDERS: OnceLock<Builders> = OnceLock::new();
    BUILDERS.get_or_init(|| {
        let level = |level: i64| Value::object([("level", level.into())]);
        let none = || Value::object([]);
        Builders::new(
            Schema::new(&schema_spec()).unwrap(),
            &[
                ("p", "paragraph", none()),
                ("pre", "code_block", none()),
                ("h1", "heading", level(1)),
                ("h2", "heading", level(2)),
                ("h3", "heading", level(3)),
                ("li", "list_item", none()),
                ("ul", "bullet_list", none()),
                ("ol", "ordered_list", none()),
                ("br", "hard_break", none()),
                ("img", "image", Value::object([("src", "img.png".into())])),
                ("hr", "horizontal_rule", none()),
                ("a", "link", Value::object([("href", "foo".into())])),
            ],
        )
    })
}

/// A mark of `schema()`.
pub fn mark(name: &str) -> Mark {
    mark_with(name, Value::Null)
}

pub fn mark_with(name: &str, attrs: Value) -> Mark {
    schema().mark_type(name).unwrap().create(&attrs).unwrap()
}

pub fn marks<const N: usize>(marks: [&Mark; N]) -> Marks {
    marks.into_iter().cloned().collect::<Vec<_>>().into()
}

/// `build!(builders, name, child...)`: a node of other builders than the default ones.
#[macro_export]
macro_rules! build {
    ($builders:expr, $name:ident $(, $child:expr)* $(,)?) => {
        $builders.node(stringify!($name), vec![$($child.into()),*])
    };
}

/// `attrs! { level: 1 }`
#[macro_export]
macro_rules! attrs {
    ($($name:ident: $value:expr),* $(,)?) => {
        $crate::Value::object([$((stringify!($name), $value.into())),*])
    };
}

macro_rules! define_builders {
    ($d:tt $kind:ident: $($name:ident)*) => {
        $(
            #[macro_export]
            macro_rules! $name {
                ($d($child:expr),* $d(,)?) => {
                    $crate::testing::builders().$kind(stringify!($name), vec![$d($child.into()),*])
                };
            }
        )*
    };
}

define_builders!($ node: doc p pre h1 h2 h3 li ul ol br img hr blockquote);
define_builders!($ mark: a em strong code);
