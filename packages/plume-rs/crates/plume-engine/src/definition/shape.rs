//! The shape of a definition. It must name the same places as the JavaScript check, which is Zod's
//! (`packages/plume/src/definition/schema.ts`), so this follows how Zod 4 gathers its issues: a
//! union says so itself, unless all but one of its options are the wrong kind of value.

use std::sync::LazyLock;

use plume_model::{Str, Value};

use super::registry::{ALWAYS, EVENTS, Entry, Kind, PASTE, RULES, STEPS, TEXTS, VIEWS};
use crate::names::{MARK_ROLES, NODE_ROLES};

#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    Name(Str),
    Index(usize),
}

pub type Path = Vec<Part>;

struct Issue {
    /// From the innermost part out.
    path: Path,
    message: String,
    /// Zod's `continue`: the value is of the right kind all the same.
    goes_on: bool,
}

enum Shape {
    Text,
    /// A text that is not empty.
    Name,
    /// A name of a node, a mark or an attribute.
    Own,
    Bool,
    Number,
    Integer {
        from_zero: bool,
    },
    Json,
    Literal(Value),
    OneOf(Vec<&'static str>),
    List(Box<Shape>),
    Filled(Box<Shape>),
    Pair(Box<Shape>, Box<Shape>),
    /// Any names for the same shape; with `Own` names, or only some.
    Record(Box<Shape>),
    OwnRecord(Box<Shape>),
    SomeOf(Vec<&'static str>, Box<Shape>),
    Object(Vec<Member>),
    Union(Vec<Shape>),
    /// Told apart by the text in one member.
    Told(&'static str, Vec<(&'static str, Shape)>),
    Lazy(fn() -> &'static Shape),
    /// With the member it is this shape, with `value` a literal, else any JSON.
    Special(&'static str, fn() -> &'static Shape),
}

struct Member {
    name: &'static str,
    optional: bool,
    shape: Shape,
}

fn member(name: &'static str, shape: Shape) -> Member {
    Member { name, optional: false, shape }
}

fn maybe(name: &'static str, shape: Shape) -> Member {
    Member { name, optional: true, shape }
}

fn wrong(wanted: &str) -> Vec<Issue> {
    let message = format!("Invalid input: expected {wanted}");
    vec![Issue { path: Vec::new(), message, goes_on: false }]
}

fn within(mut issues: Vec<Issue>, part: &Part) -> Vec<Issue> {
    for issue in &mut issues {
        issue.path.push(part.clone());
    }
    issues
}

fn is_own_name(text: &[u16]) -> bool {
    let letter =
        |unit: u16| u8::try_from(unit).is_ok_and(|byte| byte.is_ascii_alphabetic() || byte == b'_');
    let digit = |unit: u16| (48..58).contains(&unit);
    text.first().is_some_and(|unit| letter(*unit)) && text.iter().all(|u| letter(*u) || digit(*u))
}

fn is_json(value: &Value) -> bool {
    match value {
        Value::Undefined => false,
        Value::Number(number) => number.is_finite(),
        Value::Array(items) => items.iter().all(is_json),
        Value::Object(object) => object.iter().all(|(_, value)| is_json(value)),
        _ => true,
    }
}

/// `min(1)`, which looks at whatever has a length, a value of the wrong kind too.
fn too_small(value: &Value) -> Option<Issue> {
    let enough = match value {
        Value::Str(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(_) => match value.get("length") {
            Value::Undefined => true,
            length => crate::util::to_number(length) >= 1.0,
        },
        _ => true,
    };
    let message = "Too small: expected 1 or more".into();
    (!enough).then_some(Issue { path: Vec::new(), message, goes_on: true })
}

impl Shape {
    fn check(&self, value: &Value) -> Vec<Issue> {
        let ok = Vec::new();
        match self {
            Shape::Text => {
                if value.as_str().is_some() {
                    ok
                } else {
                    wrong("string")
                }
            }
            Shape::Name => {
                let mut issues = Shape::Text.check(value);
                issues.extend(too_small(value));
                issues
            }
            Shape::Own => match value.as_str() {
                None => wrong("string"),
                Some(text) if is_own_name(text) => ok,
                Some(_) => {
                    let message = "a name starts with a letter or _ and has only letters, digits \
                                   and _ after it";
                    vec![Issue { path: Vec::new(), message: message.into(), goes_on: true }]
                }
            },
            Shape::Bool => {
                if matches!(value, Value::Bool(_)) {
                    ok
                } else {
                    wrong("boolean")
                }
            }
            Shape::Number => match value {
                Value::Number(number) if number.is_finite() => ok,
                _ => wrong("number"),
            },
            Shape::Integer { from_zero } => {
                let Value::Number(number) = value else { return wrong("number") };
                if !number.is_finite() || number.fract() != 0.0 {
                    return wrong("int");
                }
                let mut issues = Vec::new();
                let mut out_of_range = |message: &str| {
                    let message = message.into();
                    issues.push(Issue { path: Vec::new(), message, goes_on: true });
                };
                if number.abs() > 9_007_199_254_740_991.0 {
                    out_of_range("Integers must be within the safe integer range.");
                }
                if *from_zero && *number < 0.0 {
                    out_of_range("Too small: expected 0 or more");
                }
                issues
            }
            Shape::Json => {
                if is_json(value) {
                    ok
                } else {
                    wrong("JSON")
                }
            }
            Shape::Literal(wanted) => {
                if crate::util::strict_eq(value, wanted) {
                    ok
                } else {
                    wrong(&wanted.to_json())
                }
            }
            Shape::OneOf(words) => {
                let known = value.as_str().is_some_and(|text| words.iter().any(|w| text.is(w)));
                if known { ok } else { wrong(&format!("one of {}", words.join(", "))) }
            }
            Shape::List(each) => {
                let Some(items) = value.as_array() else { return wrong("array") };
                let checked = items.iter().enumerate();
                checked.flat_map(|(i, item)| within(each.check(item), &Part::Index(i))).collect()
            }
            Shape::Filled(list) => {
                let mut issues = list.check(value);
                issues.extend(too_small(value));
                issues
            }
            Shape::Pair(first, second) => {
                let Some(items) = value.as_array() else { return wrong("tuple") };
                if items.len() < 2 {
                    return wrong("2 items");
                }
                let mut issues = if items.len() > 2 { wrong("2 items") } else { ok };
                issues.extend(within(first.check(&items[0]), &Part::Index(0)));
                issues.extend(within(second.check(&items[1]), &Part::Index(1)));
                issues
            }
            Shape::Record(each) => check_record(value, each, |_| true),
            Shape::OwnRecord(each) => check_record(value, each, |name| is_own_name(name)),
            Shape::SomeOf(names, each) => {
                let Some(object) = value.as_object() else { return wrong("record") };
                let known = |name: &Str| names.iter().any(|own| name.is(own));
                let mut issues = Vec::new();
                for (name, value) in object.iter().filter(|(name, _)| known(name)) {
                    issues.extend(within(each.check(value), &Part::Name(name.clone())));
                }
                issues.extend(unknown(object.iter().map(|(name, _)| name).filter(|n| !known(n))));
                issues
            }
            Shape::Object(members) => {
                let Some(object) = value.as_object() else { return wrong("object") };
                let mut issues = Vec::new();
                for Member { name, optional, shape } in members {
                    let own = value.get(name);
                    if *optional && own.is_undefined() {
                        continue;
                    }
                    issues.extend(within(shape.check(own), &Part::Name((*name).into())));
                }
                let names = object.iter().map(|(name, _)| name);
                issues.extend(unknown(names.filter(|n| !members.iter().any(|own| n.is(own.name)))));
                issues
            }
            Shape::Union(options) => {
                let mut near = Vec::new();
                for option in options {
                    let issues = option.check(value);
                    if issues.is_empty() {
                        return issues;
                    }
                    if issues.iter().all(|issue| issue.goes_on) {
                        near.push(issues);
                    }
                }
                match near.pop() {
                    Some(issues) if near.is_empty() => issues,
                    _ => wrong("one of several shapes"),
                }
            }
            Shape::Told(by, options) => {
                if value.as_object().is_none() {
                    return wrong("object");
                }
                let name = value.get(by);
                let known = |(own, _): &&(&'static str, Shape)| {
                    name.as_str().is_some_and(|name| name.is(own))
                };
                match options.iter().find(known) {
                    Some((_, shape)) => shape.check(value),
                    None => {
                        let mut issues = within(wrong("a known one"), &Part::Name((*by).into()));
                        if !name.is_undefined() && (*by == "do" || options.len() == RULES.len()) {
                            issues[0].message = format!("there is no built-in {}", name.to_json());
                        }
                        issues
                    }
                }
            }
            Shape::Lazy(shape) => shape().check(value),
            Shape::Special(by, shape) => {
                let has = |name: &str| !value.get(name).is_undefined();
                let mut issues = if has(by) {
                    shape().check(value)
                } else if has("value") {
                    Shape::Object(vec![member("value", Shape::Json)]).check(value)
                } else {
                    Shape::Json.check(value)
                };
                for issue in &mut issues {
                    issue.goes_on = true;
                }
                issues
            }
        }
    }
}

fn check_record(value: &Value, each: &Shape, known: impl Fn(&Str) -> bool) -> Vec<Issue> {
    let Some(object) = value.as_object() else { return wrong("record") };
    let mut issues = Vec::new();
    for (name, value) in object.iter().filter(|(name, _)| !name.is("__proto__")) {
        let found = if known(name) { each.check(value) } else { wrong("another name") };
        issues.extend(within(found, &Part::Name(name.clone())));
    }
    issues
}

fn unknown<'a>(names: impl Iterator<Item = &'a Str>) -> Option<Issue> {
    let names: Vec<String> = names.map(|name| Value::from(name.clone()).to_json()).collect();
    let message = format!("Unrecognized: {}", names.join(", "));
    (!names.is_empty()).then_some(Issue { path: Vec::new(), message, goes_on: true })
}

fn list(each: Shape) -> Shape {
    Shape::List(Box::new(each))
}

fn literal(value: impl Into<Value>) -> Shape {
    Shape::Literal(value.into())
}

fn text() -> Shape {
    fn shape() -> &'static Shape {
        static SHAPE: LazyLock<Shape> = LazyLock::new(|| {
            Shape::Union(vec![
                Shape::Text,
                Shape::Object(vec![member("content", literal(true))]),
                Shape::Object(vec![member("join", list(text()))]),
                Shape::Object(vec![
                    member("attr", Shape::Name),
                    maybe("as", literal("capitalised")),
                    maybe("or", text()),
                ]),
                Shape::Object(vec![
                    member("builtin", Shape::OneOf(TEXTS.to_vec())),
                    maybe("attr", Shape::Name),
                    maybe("or", text()),
                ]),
            ])
        });
        &SHAPE
    }
    Shape::Lazy(shape)
}

fn told(by: &'static str, options: Vec<(&'static str, Vec<Member>)>) -> Shape {
    let each = options.into_iter().map(|(name, members)| {
        let mut all = vec![member(by, literal(name))];
        all.extend(members);
        (name, Shape::Object(all))
    });
    Shape::Told(by, each.collect())
}

fn view() -> Shape {
    fn shape() -> &'static Shape {
        static SHAPE: LazyLock<Shape> = LazyLock::new(|| {
            let styles = Shape::OneOf(vec!["body", "secondary", "mono", "title"]);
            let tones = Shape::OneOf(vec!["link", "neutral", "missing"]);
            Shape::Union(vec![
                told(
                    "kind",
                    vec![
                        ("rule", vec![]),
                        ("icon", vec![member("name", Shape::Name)]),
                        ("text", vec![member("text", text()), maybe("style", styles)]),
                        ("image", vec![member("src", text()), maybe("alt", text())]),
                        ("pill", vec![member("text", text()), maybe("tone", tones)]),
                        (
                            "component",
                            vec![member("name", Shape::Name), member("fallback", view())],
                        ),
                    ],
                ),
                Shape::Object(vec![member("builtin", Shape::OneOf(VIEWS.to_vec()))]),
            ])
        });
        &SHAPE
    }
    Shape::Lazy(shape)
}

fn given() -> Shape {
    fn shape() -> &'static Shape {
        static SHAPE: LazyLock<Shape> = LazyLock::new(|| {
            Shape::Object(vec![
                member("arg", Shape::Name),
                maybe("alone", literal(true)),
                maybe("type", Shape::OneOf(vec!["string", "number", "integer", "fold"])),
                maybe("min", Shape::Number),
                maybe("max", Shape::Number),
                maybe("or", Shape::Json),
                maybe("required", Shape::Union(vec![literal(true), literal("filled")])),
            ])
        });
        &SHAPE
    }
    Shape::Special("arg", shape)
}

fn matched() -> Shape {
    fn shape() -> &'static Shape {
        static SHAPE: LazyLock<Shape> = LazyLock::new(|| {
            Shape::Object(vec![
                member("group", Shape::Integer { from_zero: true }),
                maybe("as", Shape::OneOf(vec!["length", "integer", "lowercase", "fold"])),
                maybe("is", Shape::Text),
                maybe("or", Shape::Json),
            ])
        });
        &SHAPE
    }
    Shape::Special("group", shape)
}

/// One object of the built-ins of a table, told apart by the member that names them.
fn builtins(
    table: &'static [Entry],
    by: &'static str,
    value: fn() -> Shape,
    more: fn() -> Vec<Member>,
) -> Shape {
    let each = table.iter().map(|entry| {
        let mut members = more();
        members.extend(entry.params.iter().map(|param| {
            let shape = match param.kind {
                Kind::Boolean => Shape::Bool,
                Kind::Integer => Shape::Integer { from_zero: false },
                Kind::Attributes => Shape::Record(Box::new(value())),
                Kind::Value => value(),
                Kind::Words(words) => Shape::OneOf(words.to_vec()),
                Kind::Node | Kind::Mark | Kind::Attribute | Kind::Text => Shape::Name,
            };
            Member { name: param.name, optional: param.optional, shape }
        }));
        (entry.name, members)
    });
    told(by, each.collect())
}

fn chain() -> Shape {
    Shape::Filled(Box::new(list(builtins(STEPS, "do", given, Vec::new))))
}

fn block() -> Shape {
    let on = || maybe("on", Shape::Record(Box::new(builtins(EVENTS, "do", given, Vec::new))));
    let html = || {
        let attribute = Shape::Object(vec![
            member("attribute", Shape::Own),
            member("data", Shape::Name),
            maybe("as", Shape::OneOf(vec!["json", "number", "fold"])),
            maybe("or", Shape::Json),
            maybe("always", literal(true)),
        ]);
        maybe(
            "html",
            Shape::Object(vec![
                member("tag", Shape::Name),
                member("type", Shape::Name),
                maybe("attributes", list(attribute)),
                maybe("content", Shape::Text),
                maybe(
                    "caption",
                    Shape::Object(vec![member("data", Shape::Name), member("text", text())]),
                ),
                maybe("text", text()),
                maybe("textAttribute", Shape::Name),
            ]),
        )
    };
    let fills = || Shape::OneOf(vec!["neutral", "info", "warning", "danger", "success"]);
    let place = || maybe("in", Shape::Name);
    let marker = told(
        "kind",
        vec![
            ("bullet", vec![place()]),
            ("checkbox", vec![member("checked", Shape::Name), place()]),
            ("number", vec![member("from", Shape::Name), place()]),
        ],
    );
    let style = Shape::Object(vec![
        maybe("indent", Shape::Number),
        maybe("marker", list(marker)),
        maybe("bar", literal(true)),
        maybe(
            "fill",
            Shape::Union(vec![
                fills(),
                Shape::Object(vec![
                    member("attr", Shape::Name),
                    member("map", Shape::Record(Box::new(fills()))),
                    member("else", fills()),
                ]),
            ]),
        ),
        maybe("title", text()),
        maybe("column", Shape::Object(vec![member("width", Shape::Name)])),
        maybe("table", Shape::OneOf(vec!["grid", "row", "cell"])),
    ]);
    let pair = Shape::Pair(Box::new(Shape::Text), Box::new(Shape::Text));
    let fold = Shape::Object(vec![
        member("attribute", Shape::Name),
        member("values", Shape::Filled(Box::new(list(pair)))),
        maybe(
            "line",
            Shape::Object(vec![member("attribute", Shape::Name), member("is", Shape::Json)]),
        ),
    ]);
    told(
        "tier",
        vec![
            ("text", vec![maybe("placeholder", text()), on(), html()]),
            ("container", vec![maybe("style", style), maybe("fold", fold), on(), html()]),
            ("atom", vec![member("view", view()), member("label", text()), on(), html()]),
        ],
    )
}

fn schema() -> Shape {
    let attrs = || {
        let each =
            Shape::Object(vec![maybe("default", Shape::Json), maybe("validate", Shape::Text)]);
        maybe("attrs", Shape::OwnRecord(Box::new(each)))
    };
    let flag = |name| maybe(name, Shape::Bool);
    let words = |name| maybe(name, Shape::Text);
    let node = Shape::Object(vec![
        member("name", Shape::Own),
        words("content"),
        words("marks"),
        words("group"),
        flag("inline"),
        flag("atom"),
        attrs(),
        flag("selectable"),
        flag("draggable"),
        flag("code"),
        maybe("whitespace", Shape::OneOf(vec!["pre", "normal"])),
        flag("definingAsContext"),
        flag("definingForContent"),
        flag("defining"),
        flag("isolating"),
        flag("linebreakReplacement"),
        maybe("tableRole", Shape::OneOf(vec!["table", "row", "cell", "header_cell"])),
    ]);
    let mark = Shape::Object(vec![
        member("name", Shape::Own),
        attrs(),
        flag("inclusive"),
        words("excludes"),
        words("group"),
        flag("spanning"),
        flag("code"),
    ]);
    Shape::Object(vec![
        maybe("topNode", Shape::Own),
        member("nodes", list(node)),
        maybe("marks", list(mark)),
    ])
}

static DEFINITION: LazyLock<Shape> = LazyLock::new(|| {
    let roles = NODE_ROLES.iter().map(|(_, name)| *name);
    let roles = roles.chain(MARK_ROLES.iter().map(|(_, name)| *name)).collect();
    let rule = || vec![member("name", Shape::Name), member("match", Shape::Name)];
    Shape::Object(vec![
        member("plume", literal(1_i64)),
        member("name", Shape::Name),
        member("schema", schema()),
        member("roles", Shape::SomeOf(roles, Box::new(Shape::Name))),
        maybe(
            "toggle",
            Shape::Object(vec![
                member("node", Shape::Name),
                maybe("attributes", Shape::Record(Box::new(Shape::Json))),
            ]),
        ),
        member("blocks", Shape::Record(Box::new(block()))),
        member("rules", list(builtins(RULES, "kind", matched, rule))),
        member("commands", Shape::Record(Box::new(chain()))),
        member(
            "keys",
            list(Shape::Object(vec![
                member("key", Shape::Name),
                maybe("only", Shape::OneOf(vec!["apple", "other"])),
                member("do", chain()),
            ])),
        ),
        member("track", list(Shape::Name)),
        member("always", list(Shape::OneOf(ALWAYS.to_vec()))),
        member("paste", list(Shape::OneOf(PASTE.to_vec()))),
        member(
            "decorations",
            list(Shape::Object(vec![
                member("group", Shape::Name),
                member("by", Shape::OneOf(vec!["engine", "host"])),
                maybe("node", Shape::Name),
                maybe("language", Shape::Name),
            ])),
        ),
    ])
});

/// Where the document is not shaped like a definition, and what was wanted there.
pub fn check(document: &Value) -> Vec<(Path, String)> {
    let issues = DEFINITION.check(document).into_iter();
    issues
        .map(|mut issue| {
            issue.path.reverse();
            (issue.path, issue.message)
        })
        .collect()
}

pub fn path_text(path: &[Part]) -> String {
    let mut out = String::new();
    for part in path {
        match part {
            Part::Index(index) => out.push_str(&format!("[{index}]")),
            Part::Name(name) => {
                if !out.is_empty() {
                    out.push('.');
                }
                out.push_str(&name.to_string_lossy());
            }
        }
    }
    out
}

/// The members an object has more than once, in a text that is valid JSON.
pub fn repeated_members(text: &str) -> Vec<Path> {
    struct Level {
        seen: Option<Vec<Str>>,
        at: Part,
    }
    let bytes = text.as_bytes();
    let mut found = Vec::new();
    let mut levels: Vec<Level> = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'{' => levels.push(Level { seen: Some(Vec::new()), at: Part::Name("".into()) }),
            b'[' => levels.push(Level { seen: None, at: Part::Index(0) }),
            b'}' | b']' => {
                levels.pop();
            }
            b',' => {
                if let Some(Level { seen: None, at: Part::Index(index) }) = levels.last_mut() {
                    *index += 1;
                }
            }
            b'"' => {
                let start = at;
                at += 1;
                while bytes[at] != b'"' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                let rest = bytes[at + 1..].iter().find(|byte| !b" \t\r\n".contains(byte));
                if rest == Some(&b':')
                    && let Some(level) = levels.last_mut()
                    && let Some(seen) = &mut level.seen
                    && let Ok(Value::Str(name)) = Value::parse(&text[start..=at])
                {
                    level.at = Part::Name(name.clone());
                    let twice = seen.contains(&name);
                    seen.push(name);
                    if twice {
                        found.push(levels.iter().map(|level| level.at.clone()).collect());
                    }
                }
            }
            _ => {}
        }
        at += 1;
    }
    found
}
