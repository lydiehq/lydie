use std::cell::Cell;
use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, OnceLock};

use crate::content::{ContentMatch, ExprCache, parse_cached};
use crate::error::{Error, ErrorKind, Result};
use crate::fragment::Fragment;
use crate::mark::{Mark, Marks, without};
use crate::node::Node;
use crate::value::{Object, Str, Value};

pub type Attrs = Arc<Object>;
pub type LeafTextFn = Arc<dyn Fn(&Node) -> Vec<u16> + Send + Sync>;
pub type DebugFn = Arc<dyn Fn(&Node) -> String + Send + Sync>;

/// The parts of a schema that are functions, by node name. JSON can give a `leafText` that is a
/// plain string.
#[derive(Default)]
pub struct Hooks {
    pub leaf_text: HashMap<String, LeafTextFn>,
    pub debug: HashMap<String, DebugFn>,
}

pub struct Attribute {
    default: Option<Value>,
    /// The types `validate` names.
    validate: Option<Vec<String>>,
}

type Attributes = Vec<(Str, Attribute)>;

impl Attribute {
    fn validate(&self, type_name: &Str, attr_name: &Str, value: &Value) -> Result<()> {
        let Some(types) = &self.validate else { return Ok(()) };
        let name = value.type_name();
        if types.iter().any(|known| known == name) {
            return Ok(());
        }
        Err(Error::range(format!(
            "Expected value of type {} for attribute {} on type {}, got {name}",
            types.join(","),
            attr_name.to_string_lossy(),
            type_name.to_string_lossy(),
        )))
    }
}

fn init_attrs(spec: &Value) -> Attributes {
    let Some(attrs) = spec.get("attrs").as_object() else { return Vec::new() };
    let read = |(name, options): &(Str, Value)| {
        let default = Some(options.get("default").clone()).filter(|value| !value.is_undefined());
        let validate = options
            .get("validate")
            .as_str()
            .map(|types| types.to_string_lossy().split('|').map(String::from).collect());
        (name.clone(), Attribute { default, validate })
    };
    attrs.iter().map(read).collect()
}

fn default_attrs(attrs: &Attributes) -> Option<Attrs> {
    let mut defaults = Object::new();
    for (name, attr) in attrs {
        defaults.set(name.clone(), attr.default.clone()?);
    }
    Some(Arc::new(defaults))
}

fn compute_attrs(type_name: &Str, attrs: &Attributes, value: &Value) -> Result<Attrs> {
    let mut built = Object::with_capacity(attrs.len());
    for (name, attr) in attrs {
        // `value && value[name]`: null itself is then the attribute's value, not its default.
        let mut given = if value.truthy() {
            value.as_object().and_then(|value| value.get(name)).cloned().unwrap_or_default()
        } else {
            value.clone()
        };
        if given.is_undefined() {
            given = attr.default.clone().ok_or_else(|| {
                let name = name.to_string_lossy();
                Error::range(format!("No value supplied for attribute {name}"))
            })?;
        } else {
            attr.validate(type_name, name, &given)?;
        }
        built.set(name.clone(), given);
    }
    Ok(Arc::new(built))
}

pub(crate) fn check_attrs(
    attrs: &Attributes,
    values: &Attrs,
    kind: &str,
    type_name: &Str,
) -> Result<()> {
    for (name, _) in values.iter() {
        if !attrs.iter().any(|(known, _)| known == name) {
            return Err(Error::range(format!(
                "Unsupported attribute {} for {kind} of type {}",
                name.to_string_lossy(),
                type_name.to_string_lossy(),
            )));
        }
    }
    for (name, attr) in attrs {
        attr.validate(type_name, name, values.get(name).unwrap_or(&Value::Undefined))?;
    }
    Ok(())
}

/// JavaScript's default for a parameter: undefined is null.
fn or_null(value: &Value) -> &Value {
    if value.is_undefined() { &Value::Null } else { value }
}

pub struct NodeTypeData {
    name: Str,
    name_str: String,
    schema: OnceLock<Schema>,
    spec: Value,
    groups: Vec<Str>,
    attrs: Attributes,
    default_attrs: Option<Attrs>,
    required_attrs: bool,
    is_block: bool,
    is_text: bool,
    atom: bool,
    defining: bool,
    defining_as_context: bool,
    defining_for_content: bool,
    isolating: bool,
    whitespace: Str,
    leaf_text: Option<LeafTextFn>,
    debug: Option<DebugFn>,
    content: OnceLock<ContentMatch>,
    mark_set: OnceLock<Option<Vec<MarkType>>>,
}

/// A type of node in one schema, compared by identity.
#[derive(Clone, Copy)]
pub struct NodeType(&'static NodeTypeData);

impl PartialEq for NodeType {
    fn eq(&self, other: &NodeType) -> bool {
        std::ptr::eq(self.0, other.0)
    }
}

impl Eq for NodeType {}

impl fmt::Debug for NodeType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name_str())
    }
}

fn split_names(value: &Value) -> Vec<Str> {
    match value.as_str() {
        Some(names) if !names.is_empty() => {
            names.split(|unit| *unit == 32).map(Str::from).collect()
        }
        _ => Vec::new(),
    }
}

impl NodeType {
    fn new(name: &Str, spec: &Value, hooks: &Hooks) -> NodeType {
        let name_str = name.to_string_lossy();
        let attrs = init_attrs(spec);
        let is_text = name_str == "text";
        let whitespace = match spec.get("whitespace").as_str() {
            Some(whitespace) if !whitespace.is_empty() => whitespace.clone(),
            _ if spec.get("code").truthy() => "pre".into(),
            _ => "normal".into(),
        };
        let constant = spec.get("leafText").as_str().map(|text| -> LeafTextFn {
            let text = text.to_vec();
            Arc::new(move |_| text.clone())
        });
        NodeType(Box::leak(Box::new(NodeTypeData {
            name: name.clone(),
            schema: OnceLock::new(),
            groups: split_names(spec.get("group")),
            default_attrs: default_attrs(&attrs),
            required_attrs: attrs.iter().any(|(_, attr)| attr.default.is_none()),
            attrs,
            is_block: !(spec.get("inline").truthy() || is_text),
            is_text,
            atom: spec.get("atom").truthy(),
            defining: spec.get("defining").truthy(),
            defining_as_context: spec.get("definingAsContext").truthy(),
            defining_for_content: spec.get("definingForContent").truthy(),
            isolating: spec.get("isolating").truthy(),
            whitespace,
            leaf_text: hooks.leaf_text.get(&name_str).cloned().or(constant),
            debug: hooks.debug.get(&name_str).cloned(),
            name_str,
            spec: spec.clone(),
            content: OnceLock::new(),
            mark_set: OnceLock::new(),
        })))
    }

    pub fn name(self) -> &'static Str {
        &self.0.name
    }

    pub fn name_str(self) -> &'static str {
        &self.0.name_str
    }

    pub fn schema(self) -> Schema {
        *self.0.schema.get().expect("the schema is set before its types are given out")
    }

    pub fn spec(self) -> &'static Value {
        &self.0.spec
    }

    pub(crate) fn attributes(self) -> &'static Attributes {
        &self.0.attrs
    }

    pub fn default_attrs(self) -> Option<&'static Attrs> {
        self.0.default_attrs.as_ref()
    }

    pub fn is_block(self) -> bool {
        self.0.is_block
    }

    pub fn is_text(self) -> bool {
        self.0.is_text
    }

    pub fn is_inline(self) -> bool {
        !self.0.is_block
    }

    pub fn inline_content(self) -> bool {
        self.content_match().inline_content()
    }

    pub fn is_textblock(self) -> bool {
        self.0.is_block && self.inline_content()
    }

    pub fn is_leaf(self) -> bool {
        self.content_match() == ContentMatch::empty()
    }

    pub fn is_atom(self) -> bool {
        self.0.atom || self.is_leaf()
    }

    pub fn is_defining(self) -> bool {
        self.0.defining
    }

    pub fn is_defining_as_context(self) -> bool {
        self.0.defining_as_context
    }

    pub fn is_defining_for_content(self) -> bool {
        self.0.defining_for_content
    }

    pub fn is_isolating(self) -> bool {
        self.0.isolating
    }

    pub fn whitespace(self) -> &'static Str {
        &self.0.whitespace
    }

    pub fn leaf_text(self) -> Option<&'static LeafTextFn> {
        self.0.leaf_text.as_ref()
    }

    pub(crate) fn debug_fn(self) -> Option<&'static DebugFn> {
        self.0.debug.as_ref()
    }

    pub fn is_in_group(self, group: &Str) -> bool {
        self.0.groups.contains(group)
    }

    pub fn content_match(self) -> ContentMatch {
        self.0.content.get().copied().unwrap_or_else(ContentMatch::empty)
    }

    /// The marks allowed in this node, none for all of them.
    pub fn mark_set(self) -> Option<&'static [MarkType]> {
        self.0.mark_set.get().and_then(|set| set.as_deref())
    }

    pub fn has_required_attrs(self) -> bool {
        self.0.required_attrs
    }

    /// Whether content that is missing can be filled with a node of this type.
    pub(crate) fn generatable(self) -> bool {
        !(self.0.is_text || self.0.required_attrs)
    }

    pub fn compatible_content(self, other: NodeType) -> bool {
        self == other || self.content_match().compatible(other.content_match())
    }

    fn compute_attrs(self, attrs: &Value) -> Result<Attrs> {
        let attrs = or_null(attrs);
        match self.default_attrs() {
            Some(defaults) if !attrs.truthy() => Ok(defaults.clone()),
            _ => compute_attrs(&self.0.name, &self.0.attrs, attrs),
        }
    }

    pub fn create(
        self,
        attrs: &Value,
        content: Option<Fragment>,
        marks: Option<&[Mark]>,
    ) -> Result<Node> {
        if self.is_text() {
            let message = "NodeType.create can't construct text nodes";
            return Err(Error::new(ErrorKind::Other, message));
        }
        let content = content.unwrap_or_else(Fragment::empty);
        Ok(Node::new(self, self.compute_attrs(attrs)?, content, Marks::set_from(marks)))
    }

    pub fn create_checked(
        self,
        attrs: &Value,
        content: Option<Fragment>,
        marks: Option<&[Mark]>,
    ) -> Result<Node> {
        let content = content.unwrap_or_else(Fragment::empty);
        self.check_content(&content)?;
        Ok(Node::new(self, self.compute_attrs(attrs)?, content, Marks::set_from(marks)))
    }

    pub fn create_and_fill(
        self,
        attrs: &Value,
        content: Option<Fragment>,
        marks: Option<&[Mark]>,
    ) -> Result<Option<Node>> {
        let _level = FillLevel::enter()?;
        let attrs = self.compute_attrs(attrs)?;
        let mut content = content.unwrap_or_else(Fragment::empty);
        if content.size() != 0 {
            let Some(before) = self.content_match().fill_before(&content, false, 0)? else {
                return Ok(None);
            };
            content = before.append(&content);
        }
        let Some(matched) = self.content_match().match_all(&content) else { return Ok(None) };
        let Some(after) = matched.fill_to_end()? else { return Ok(None) };
        Ok(Some(Node::new(self, attrs, content.append(&after), Marks::set_from(marks))))
    }

    pub fn valid_content(self, content: &Fragment) -> bool {
        self.content_match().match_all(content).is_some_and(ContentMatch::valid_end)
            && content.marks_from(0).all(|marks| self.allows_marks(marks))
    }

    pub(crate) fn check_content(self, content: &Fragment) -> Result<()> {
        if self.valid_content(content) {
            return Ok(());
        }
        let shown = content.debug_text();
        let shown = String::from_utf16_lossy(&shown[..shown.len().min(50)]);
        Err(Error::range(format!("Invalid content for node {}: {shown}", self.name_str())))
    }

    pub fn allows_mark_type(self, mark_type: MarkType) -> bool {
        self.mark_set().is_none_or(|set| set.contains(&mark_type))
    }

    pub fn allows_marks(self, marks: &[Mark]) -> bool {
        marks.iter().all(|mark| self.allows_mark_type(mark.mark_type()))
    }

    pub fn allowed_marks(self, marks: &Marks) -> Marks {
        if self.allows_marks(marks) {
            return marks.clone();
        }
        let allowed = marks.iter().filter(|mark| self.allows_mark_type(mark.mark_type()));
        let copy: Vec<Mark> = allowed.cloned().collect();
        if copy.is_empty() { Marks::none() } else { copy.into() }
    }
}

thread_local! {
    static FILL_LEVEL: Cell<u32> = const { Cell::new(0) };
}

/// A schema can ask for endless content (`a: "b"`, `b: "a"`), which JavaScript finds out by
/// running out of stack.
struct FillLevel;

impl FillLevel {
    fn enter() -> Result<FillLevel> {
        FILL_LEVEL.with(|level| {
            if level.get() >= 200 {
                return Err(Error::range("Maximum call stack size exceeded"));
            }
            level.set(level.get() + 1);
            Ok(FillLevel)
        })
    }
}

impl Drop for FillLevel {
    fn drop(&mut self) {
        FILL_LEVEL.with(|level| level.set(level.get() - 1));
    }
}

pub struct MarkTypeData {
    name: Str,
    name_str: String,
    rank: usize,
    schema: OnceLock<Schema>,
    spec: Value,
    attrs: Attributes,
    non_inclusive: bool,
    instance: OnceLock<Option<Mark>>,
    excluded: OnceLock<Vec<MarkType>>,
}

/// A type of mark in one schema, compared by identity.
#[derive(Clone, Copy)]
pub struct MarkType(&'static MarkTypeData);

impl PartialEq for MarkType {
    fn eq(&self, other: &MarkType) -> bool {
        std::ptr::eq(self.0, other.0)
    }
}

impl Eq for MarkType {}

impl fmt::Debug for MarkType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name_str())
    }
}

impl MarkType {
    fn new(name: &Str, rank: usize, spec: &Value) -> MarkType {
        let mark_type = MarkType(Box::leak(Box::new(MarkTypeData {
            name: name.clone(),
            name_str: name.to_string_lossy(),
            rank,
            schema: OnceLock::new(),
            spec: spec.clone(),
            attrs: init_attrs(spec),
            non_inclusive: matches!(spec.get("inclusive"), Value::Bool(false)),
            instance: OnceLock::new(),
            excluded: OnceLock::new(),
        })));
        let defaults = default_attrs(&mark_type.0.attrs);
        let _ = mark_type.0.instance.set(defaults.map(|attrs| Mark::new(mark_type, attrs)));
        mark_type
    }

    pub fn name(self) -> &'static Str {
        &self.0.name
    }

    pub fn name_str(self) -> &'static str {
        &self.0.name_str
    }

    pub fn rank(self) -> usize {
        self.0.rank
    }

    pub fn schema(self) -> Schema {
        *self.0.schema.get().expect("the schema is set before its types are given out")
    }

    pub fn spec(self) -> &'static Value {
        &self.0.spec
    }

    /// `spec.inclusive === false`
    pub fn is_non_inclusive(self) -> bool {
        self.0.non_inclusive
    }

    pub(crate) fn attributes(self) -> &'static Attributes {
        &self.0.attrs
    }

    /// The mark every `create` without attributes returns, when all attributes have defaults.
    pub fn instance(self) -> Option<&'static Mark> {
        self.0.instance.get().and_then(Option::as_ref)
    }

    pub fn create(self, attrs: &Value) -> Result<Mark> {
        let attrs = or_null(attrs);
        match self.instance() {
            Some(instance) if !attrs.truthy() => Ok(instance.clone()),
            _ => Ok(Mark::new(self, compute_attrs(&self.0.name, &self.0.attrs, attrs)?)),
        }
    }

    pub fn remove_from_set(self, set: &Marks) -> Marks {
        let mut set = set.clone();
        while let Some(i) = set.iter().position(|mark| mark.mark_type() == self) {
            set = without(&set, i);
        }
        set
    }

    pub fn is_in_set(self, set: &[Mark]) -> Option<&Mark> {
        set.iter().find(|mark| mark.mark_type() == self)
    }

    pub fn excludes(self, other: MarkType) -> bool {
        self.0.excluded.get().is_some_and(|excluded| excluded.contains(&other))
    }
}

pub struct SchemaData {
    spec: Value,
    nodes: Vec<NodeType>,
    marks: Vec<MarkType>,
    top: NodeType,
    text: NodeType,
    linebreak_replacement: OnceLock<NodeType>,
}

/// A schema. It and all it holds live as long as the program: a host has one or a few, and types,
/// marks and automata point to each other in circles.
#[derive(Clone, Copy)]
pub struct Schema(&'static SchemaData);

impl PartialEq for Schema {
    fn eq(&self, other: &Schema) -> bool {
        std::ptr::eq(self.0, other.0)
    }
}

impl Eq for Schema {}

impl fmt::Debug for Schema {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Schema({:?}, {:?})", self.nodes(), self.marks())
    }
}

fn entries(spec: &Value) -> impl Iterator<Item = &(Str, Value)> {
    spec.as_object().into_iter().flat_map(|object| object.iter())
}

impl Schema {
    pub fn new(spec: &Value) -> Result<Schema> {
        Schema::with_hooks(spec, &Hooks::default())
    }

    /// `new Schema(spec)`, from the spec's JSON.
    pub fn with_hooks(spec: &Value, hooks: &Hooks) -> Result<Schema> {
        let nodes: Vec<NodeType> = entries(spec.get("nodes"))
            .map(|(name, spec)| NodeType::new(name, spec, hooks))
            .collect();
        let find = |name: &Str| nodes.iter().copied().find(|node_type| node_type.name() == name);
        let top = match spec.get("topNode").as_str() {
            Some(name) if !name.is_empty() => name.clone(),
            _ => "doc".into(),
        };
        let Some(top) = find(&top) else {
            let top = top.to_string_lossy();
            return Err(Error::range(format!("Schema is missing its top node type ('{top}')")));
        };
        let Some(text) = find(&"text".into()) else {
            return Err(Error::range("Every schema needs a 'text' type"));
        };
        if !text.0.attrs.is_empty() {
            return Err(Error::range("The text node type should not have attributes"));
        }
        let marks: Vec<MarkType> = entries(spec.get("marks"))
            .enumerate()
            .map(|(rank, (name, spec))| MarkType::new(name, rank, spec))
            .collect();
        let schema = Schema(Box::leak(Box::new(SchemaData {
            spec: spec.clone(),
            nodes,
            marks,
            top,
            text,
            linebreak_replacement: OnceLock::new(),
        })));
        for node_type in schema.nodes() {
            let _ = node_type.0.schema.set(schema);
        }
        for mark_type in schema.marks() {
            let _ = mark_type.0.schema.set(schema);
        }
        schema.link_nodes()?;
        for mark_type in schema.marks() {
            let excluded = match mark_type.spec().get("excludes") {
                Value::Undefined | Value::Null => vec![*mark_type],
                names => schema.gather_marks(&split_names(names))?,
            };
            let _ = mark_type.0.excluded.set(excluded);
        }
        Ok(schema)
    }

    fn link_nodes(self) -> Result<()> {
        let mut cache = ExprCache::new();
        for node_type in self.nodes() {
            if self.mark_type_units(node_type.name()).is_some() {
                let name = node_type.name_str();
                return Err(Error::range(format!("{name} can not be both a node and a mark")));
            }
            let spec = node_type.spec();
            let content = match spec.as_object() {
                Some(spec) => parse_cached(spec, self.nodes(), &mut cache)?,
                None => ContentMatch::empty(),
            };
            let _ = node_type.0.content.set(content);
            if spec.get("linebreakReplacement").truthy() {
                if self.linebreak_replacement().is_some() {
                    return Err(Error::range("Multiple linebreak nodes defined"));
                }
                if !node_type.is_inline() || !node_type.is_leaf() {
                    let message = "Linebreak replacement nodes must be inline leaf nodes";
                    return Err(Error::range(message));
                }
                let _ = self.0.linebreak_replacement.set(*node_type);
            }
            let mark_set = match spec.get("marks").as_str() {
                Some(names) if names.is("_") => None,
                Some(names) if !names.is_empty() => {
                    Some(self.gather_marks(&split_names(spec.get("marks")))?)
                }
                Some(_) => Some(Vec::new()),
                None if !node_type.inline_content() => Some(Vec::new()),
                None => None,
            };
            let _ = node_type.0.mark_set.set(mark_set);
        }
        Ok(())
    }

    fn gather_marks(self, names: &[Str]) -> Result<Vec<MarkType>> {
        let mut found = Vec::new();
        for name in names {
            if let Some(mark_type) = self.mark_type_units(name) {
                found.push(mark_type);
                continue;
            }
            let before = found.len();
            found.extend(self.marks().iter().copied().filter(|mark_type| {
                name.is("_") || split_names(mark_type.spec().get("group")).contains(name)
            }));
            if found.len() == before {
                let name = name.to_string_lossy();
                return Err(Error::new(ErrorKind::Syntax, format!("Unknown mark type: '{name}'")));
            }
        }
        Ok(found)
    }

    pub fn spec(self) -> &'static Value {
        &self.0.spec
    }

    /// The node types in the order of JavaScript's `schema.nodes`.
    pub fn nodes(self) -> &'static [NodeType] {
        &self.0.nodes
    }

    pub fn marks(self) -> &'static [MarkType] {
        &self.0.marks
    }

    pub fn top_node_type(self) -> NodeType {
        self.0.top
    }

    pub fn text_type(self) -> NodeType {
        self.0.text
    }

    pub fn linebreak_replacement(self) -> Option<NodeType> {
        self.0.linebreak_replacement.get().copied()
    }

    pub fn node_type(self, name: &str) -> Result<NodeType> {
        self.node_type_units(&name.into())
    }

    pub fn node_type_units(self, name: &Str) -> Result<NodeType> {
        self.nodes()
            .iter()
            .copied()
            .find(|node_type| node_type.name() == name)
            .ok_or_else(|| Error::range(format!("Unknown node type: {}", name.to_string_lossy())))
    }

    pub fn mark_type(self, name: &str) -> Option<MarkType> {
        self.mark_type_units(&name.into())
    }

    pub fn mark_type_units(self, name: &Str) -> Option<MarkType> {
        self.marks().iter().copied().find(|mark_type| mark_type.name() == name)
    }

    pub fn node(
        self,
        name: &str,
        attrs: &Value,
        content: Option<Fragment>,
        marks: Option<&[Mark]>,
    ) -> Result<Node> {
        self.node_type(name)?.create_checked(attrs, content, marks)
    }

    pub fn text(self, text: impl Into<Str>, marks: Option<&[Mark]>) -> Result<Node> {
        let attrs = self.0.text.default_attrs().cloned().unwrap_or_default();
        Node::new_text(self.0.text, attrs, text.into(), Marks::set_from(marks))
    }

    pub fn node_from_json(self, json: &Value) -> Result<Node> {
        Node::from_json(self, json)
    }
}
