use std::sync::Arc;

use plume_model::{Fragment, MarkType, Node, NodeType, Object, Result, Schema, Str, Value};

use crate::html::own::HtmlSpec;
use crate::util::{attr, missing, nullish, strict_eq, with_attr};

macro_rules! roles {
    ($name:ident, $all:ident: $($role:ident $text:literal)*) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $name { $($role),* }

        pub const $all: &[($name, &str)] = &[$(($name::$role, $text)),*];

        impl $name {
            pub fn name(self) -> &'static str {
                $all[self as usize].1
            }
        }
    };
}

roles! { NodeRole, NODE_ROLES:
    Paragraph "paragraph"
    LineBreak "lineBreak"
    Heading "heading"
    CodeBlock "codeBlock"
    Quote "quote"
    BulletList "bulletList"
    OrderedList "orderedList"
    TaskList "taskList"
    ListItem "listItem"
    TaskItem "taskItem"
    Callout "callout"
    ColumnList "columnList"
    Column "column"
    Rule "rule"
    Image "image"
    Table "table"
    TableRow "tableRow"
    TableCell "tableCell"
    TableHeader "tableHeader"
}

roles! { MarkRole, MARK_ROLES:
    Bold "bold"
    Italic "italic"
    Strike "strike"
    Highlight "highlight"
    Underline "underline"
    Code "code"
    Link "link"
}

/// How a container keeps its fold: an attribute that is null when it does not fold.
#[derive(Clone, Debug)]
pub struct Fold {
    pub attribute: Str,
    /// The words for open and closed. A change keeps to the pair a node uses, a new fold is written
    /// in the first.
    pub values: Vec<(Str, Str)>,
    /// Its first child is its line when this attribute is so (a toggle).
    pub line: Option<(Str, Value)>,
}

#[derive(Clone, Debug)]
pub struct ToggleSpec {
    pub node: Option<NodeType>,
    pub attributes: Object,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TablePart {
    Table,
    Row,
    Cell,
    Header,
}

/// What a definition calls the nodes and marks the built-ins know how to edit, on one schema.
pub struct Names {
    pub schema: Schema,
    nodes: [Option<NodeType>; NODE_ROLES.len()],
    marks: [Option<MarkType>; MARK_ROLES.len()],
    folds: Vec<(NodeType, Fold)>,
    pub toggle: Option<ToggleSpec>,
    parts: Vec<(NodeType, TablePart)>,
    /// In the definition's order: the last role a node is given is what it is.
    roles: Vec<(NodeType, NodeRole)>,
    /// By the names of blocks, which the schema may lack.
    pub html: Vec<(Option<NodeType>, HtmlSpec)>,
}

pub type Cx = Arc<Names>;

fn word(value: &Value) -> Str {
    value.to_js_string()
}

impl Names {
    pub fn new(schema: Schema, definition: &Value) -> Names {
        let roles = definition.get("roles");
        let node =
            |value: &Value| value.as_str().and_then(|name| schema.node_type_units(name).ok());
        let nodes: Vec<_> = NODE_ROLES.iter().map(|(_, role)| node(roles.get(role))).collect();
        let mark = |role: &str| roles.get(role).as_str().and_then(|n| schema.mark_type_units(n));
        let marks: Vec<_> = MARK_ROLES.iter().map(|(_, role)| mark(role)).collect();

        let mut folds = Vec::new();
        for (name, block) in definition.get("blocks").as_object().into_iter().flat_map(|b| b.iter())
        {
            let fold = block.get("fold");
            if !block.get("tier").as_str().is_some_and(|tier| tier.is("container"))
                || !fold.truthy()
            {
                continue;
            }
            let Ok(node_type) = schema.node_type_units(name) else { continue };
            let pairs = fold.get("values").as_array().unwrap_or_default().iter();
            let line = fold.get("line");
            let line = line.truthy().then(|| (word(line.get("attribute")), line.get("is").clone()));
            folds.push((
                node_type,
                Fold {
                    attribute: word(fold.get("attribute")),
                    values: pairs
                        .filter_map(|pair| {
                            let [open, closed] = pair.as_array()? else { return None };
                            Some((word(open), word(closed)))
                        })
                        .collect(),
                    line,
                },
            ));
        }
        let toggle = definition.get("toggle");
        let toggle = toggle.truthy().then(|| ToggleSpec {
            node: node(toggle.get("node")),
            attributes: toggle
                .get("attributes")
                .as_object()
                .map(|a| (**a).clone())
                .unwrap_or_default(),
        });

        let blocks = definition.get("blocks").as_object().into_iter().flat_map(|b| b.iter());
        let html = blocks.filter(|(_, block)| block.get("html").truthy());
        let html = html.map(|(name, block)| {
            (schema.node_type_units(name).ok(), HtmlSpec::read(block.get("html")))
        });

        let given = roles.as_object().into_iter().flat_map(|roles| roles.iter());
        let roles_of = given.filter_map(|(role, name)| {
            let (role, _) = NODE_ROLES.iter().find(|(_, own)| role.is(own))?;
            Some((node(name)?, *role))
        });

        let mut parts = Vec::new();
        for node_type in schema.nodes() {
            let role = node_type.spec().get("tableRole");
            let is = |name: &str, role_of: NodeRole| {
                role.as_str().is_some_and(|role| role.is(name))
                    || nodes[role_of as usize] == Some(*node_type)
            };
            for (name, role, part) in [
                ("table", NodeRole::Table, TablePart::Table),
                ("row", NodeRole::TableRow, TablePart::Row),
                ("cell", NodeRole::TableCell, TablePart::Cell),
                ("header_cell", NodeRole::TableHeader, TablePart::Header),
            ] {
                if is(name, role) {
                    parts.push((*node_type, part));
                }
            }
        }
        Names {
            schema,
            nodes: nodes.try_into().unwrap_or([None; NODE_ROLES.len()]),
            marks: marks.try_into().unwrap_or([None; MARK_ROLES.len()]),
            folds,
            toggle,
            parts,
            roles: roles_of.collect(),
            html: html.collect(),
        }
    }

    pub fn node(&self, role: NodeRole) -> Option<NodeType> {
        self.nodes[role as usize]
    }

    /// The type of a role the caller has checked.
    pub fn needed(&self, role: NodeRole) -> Result<NodeType> {
        self.node(role).ok_or_else(|| missing(role.name()))
    }

    pub fn mark(&self, role: MarkRole) -> Option<MarkType> {
        self.marks[role as usize]
    }

    pub fn role_of(&self, node_type: NodeType) -> Option<NodeRole> {
        self.roles.iter().rfind(|(own, _)| *own == node_type).map(|(_, role)| *role)
    }

    pub fn is(&self, node: &Node, role: NodeRole) -> bool {
        self.node(role) == Some(node.node_type())
    }

    pub fn is_list(&self, node: &Node) -> bool {
        self.is(node, NodeRole::BulletList)
            || self.is(node, NodeRole::OrderedList)
            || self.is(node, NodeRole::TaskList)
    }

    pub fn is_item(&self, node: &Node) -> bool {
        self.is(node, NodeRole::ListItem) || self.is(node, NodeRole::TaskItem)
    }

    fn is_part(&self, node: &Node, part: TablePart) -> bool {
        self.parts.iter().any(|(own, of)| *of == part && *own == node.node_type())
    }

    pub fn is_table(&self, node: &Node) -> bool {
        self.is_part(node, TablePart::Table)
    }

    pub fn is_row(&self, node: &Node) -> bool {
        self.is_part(node, TablePart::Row)
    }

    pub fn is_header_cell(&self, node: &Node) -> bool {
        self.is_part(node, TablePart::Header)
    }

    pub fn is_cell(&self, node: &Node) -> bool {
        self.is_header_cell(node) || self.is_part(node, TablePart::Cell)
    }

    pub fn is_table_part(&self, node: &Node) -> bool {
        self.parts.iter().any(|(own, _)| *own == node.node_type())
    }

    pub fn fold_of(&self, node: &Node) -> Option<&Fold> {
        self.fold_of_type(node.node_type())
    }

    pub fn fold_of_type(&self, node_type: NodeType) -> Option<&Fold> {
        self.folds.iter().find(|(own, _)| *own == node_type).map(|(_, fold)| fold)
    }

    /// Whether a node is of a kind that may fold, whether or not this one does.
    pub fn may_fold(&self, node: Option<&Node>) -> bool {
        node.is_some_and(|node| self.fold_of(node).is_some())
    }

    pub fn is_toggle(&self, node: &Node) -> bool {
        self.fold_of(node)
            .and_then(|fold| fold.line.as_ref())
            .is_some_and(|(attribute, is)| strict_eq(attr(node.attrs(), attribute), is))
    }

    pub fn is_foldable(&self, node: &Node) -> bool {
        self.fold_of(node).is_some_and(|fold| !nullish(attr(node.attrs(), &fold.attribute)))
    }

    pub fn is_closed(&self, node: &Node) -> bool {
        self.fold_of(node).is_some_and(|fold| {
            let value = attr(node.attrs(), &fold.attribute).as_str();
            value.is_some_and(|value| fold.values.iter().any(|(_, closed)| closed == value))
        })
    }

    /// The node's attributes with its fold open or closed, in the words it uses.
    pub fn folded(&self, node: &Node, open: bool) -> Result<Value> {
        let fold = self.fold_of(node).ok_or_else(|| missing("a fold"))?;
        let value = self.fold_value(node.node_type(), open, Some(node))?;
        Ok(with_attr(node.attrs(), &fold.attribute, value))
    }

    pub fn fold_value(&self, of: NodeType, open: bool, like: Option<&Node>) -> Result<Str> {
        let fold = self.fold_of_type(of).ok_or_else(|| missing("a fold"))?;
        let now = like.and_then(|node| attr(node.attrs(), &fold.attribute).as_str());
        let uses = |pair: &&(Str, Str)| now.is_some_and(|now| pair.0 == *now || pair.1 == *now);
        let pair = fold.values.iter().find(uses).or(fold.values.first());
        let (word_open, word_closed) = pair.ok_or_else(|| missing("a fold's words"))?;
        Ok(if open { word_open } else { word_closed }.clone())
    }

    /// Whether a word stands for an open fold (true) or a closed one (false) in any of the pairs.
    pub fn open_word(&self, node: Option<NodeType>, value: &Value) -> Option<bool> {
        let value = value.as_str()?;
        let fold = self.fold_of_type(node?)?;
        fold.values.iter().find_map(|(open, closed)| {
            if open == value { Some(true) } else { (closed == value).then_some(false) }
        })
    }

    /// A new toggle around `content`.
    pub fn make_toggle(&self, open: bool, content: Vec<Node>) -> Result<Node> {
        let toggle = self.toggle.as_ref().ok_or_else(|| missing("a toggle"))?;
        let node_type = toggle.node.ok_or_else(|| missing("a toggle's node"))?;
        let fold = self.fold_of_type(node_type).ok_or_else(|| missing("a fold"))?;
        let value = self.fold_value(node_type, open, None)?;
        let attrs = with_attr(&toggle.attributes, &fold.attribute, value);
        node_type.create(&attrs, Some(Fragment::from(content)), None)
    }
}
