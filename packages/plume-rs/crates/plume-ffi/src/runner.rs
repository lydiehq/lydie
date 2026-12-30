//! The operations of `harness/runner.ts`, with the same results. A result differs from
//! JavaScript's in nothing, down to the order of keys.

use std::collections::HashMap;
use std::sync::Arc;

use plume_model::{
    ContentMatch, Error, ErrorKind, Fragment, LeafText, Mark, Marks, Node, NodeRange, NodeType,
    Object, ResolvedPos, Result, Schema, Slice, Value,
};
use plume_transform::{
    BlockAttrs, MapResult, Mappable, Mapping, MarkSelector, Step, StepMap, Transform, Wrapper,
    can_join, can_split, drop_point, find_wrapping, insert_point, join_point, lift_target,
    replace_step,
};

pub struct Runner {
    schema: Schema,
    tr: Transform,
}

pub fn failure(error: &Error) -> Value {
    let kind = error.kind();
    let message = match kind {
        ErrorKind::Replace | ErrorKind::Transform => error.message().into(),
        _ => Value::Undefined,
    };
    Value::object([("error", kind.name().into()), ("message", message)])
}

pub(crate) fn attempt(value: Result<Value>) -> Value {
    value.unwrap_or_else(|error| failure(&error))
}

pub(crate) fn list<T>(items: impl IntoIterator<Item = T>, json: impl FnMut(T) -> Value) -> Value {
    Value::array(items.into_iter().map(json).collect())
}

fn units(text: Vec<u16>) -> Value {
    Value::Str(text.into())
}

fn node_json(node: Option<&Node>) -> Value {
    node.map_or(Value::Null, Node::to_json)
}

fn fragment_json(fragment: &Fragment) -> Value {
    list(fragment.children(), Node::to_json)
}

pub(crate) fn slice_json(slice: &Slice) -> Value {
    Value::array(vec![
        fragment_json(&slice.content),
        slice.open_start.into(),
        slice.open_end.into(),
        slice.size().into(),
    ])
}

fn names(types: &[NodeType]) -> Value {
    list(types, |node_type| node_type.name().clone().into())
}

fn result_json(result: &MapResult) -> Value {
    Value::array(vec![
        result.pos.into(),
        i32::from(result.del_info).into(),
        result.recover.into(),
        result.deleted().into(),
        result.deleted_before().into(),
        result.deleted_after().into(),
        result.deleted_across().into(),
    ])
}

fn type_name(node_type: Option<NodeType>) -> Value {
    node_type.map(|node_type| node_type.name().clone()).into()
}

fn match_json(start: ContentMatch) -> Value {
    let states = start.states();
    let index = |state| states.iter().position(|other| *other == state);
    list(&states, |state| {
        let edges = list(state.edges(), |edge| {
            Value::array(vec![edge.node_type.name().clone().into(), index(edge.next).into()])
        });
        Value::array(vec![state.valid_end().into(), edges, type_name(state.default_type())])
    })
}

fn pos_json(pos: &ResolvedPos) -> Result<Value> {
    let mut path = Vec::new();
    for d in 0..=pos.depth() {
        let outside = |at: Result<i64>| if d > 0 { at.map(Value::from) } else { Ok(Value::Null) };
        path.push(Value::array(vec![
            pos.node(d)?.node_type().name().clone().into(),
            pos.index(d)?.into(),
            pos.index_after(d)?.into(),
            pos.start(d)?.into(),
            pos.end(d)?.into(),
            outside(pos.before(d))?,
            outside(pos.after(d))?,
        ]));
    }
    Ok(Value::object([
        ("pos", pos.pos().into()),
        ("depth", pos.depth().into()),
        ("parentOffset", pos.parent_offset().into()),
        ("textOffset", pos.text_offset().into()),
        ("path", path.into()),
        ("nodeBefore", node_json(pos.node_before()?.as_ref())),
        ("nodeAfter", node_json(pos.node_after()?.as_ref())),
        ("marks", pos.marks().to_json()),
        ("text", pos.debug_text().as_str().into()),
    ]))
}

pub(crate) fn map_json(map: &StepMap) -> Value {
    Value::array(vec![map.is_inverted().into(), map.ranges_json()])
}

pub(crate) fn shared(before: &Node, after: &Node) -> Value {
    let mut known = HashMap::new();
    before.descendants(|node, pos, _, _| {
        known.entry(node.id()).or_insert(pos);
        true
    });
    let mut out = Vec::new();
    after.descendants(|node, pos, _, _| match known.get(&node.id()) {
        None => true,
        Some(old) => {
            out.push(Value::array(vec![pos.into(), (*old).into()]));
            false
        }
    });
    out.into()
}

fn mapping_json(mapping: &Mapping, positions: &Value) -> Value {
    let results = list(positions.as_array().unwrap_or_default(), |pos| {
        let at = pos.as_int().unwrap_or_default();
        Value::array(vec![
            pos.clone(),
            mapping.map(at, -1).into(),
            mapping.map(at, 1).into(),
            result_json(&mapping.map_result(at, -1)),
            result_json(&mapping.map_result(at, 1)),
        ])
    });
    Value::object([
        ("maps", list(mapping.maps(), map_json)),
        ("range", vec![mapping.from().into(), mapping.to().into()].into()),
        ("mirrors", list(0..mapping.maps().len(), |i| mapping.get_mirror(i).into())),
        ("results", results),
    ])
}

fn wrappers_json(wrappers: Option<&[Wrapper]>) -> Value {
    let Some(wrappers) = wrappers else { return Value::Null };
    list(wrappers, |Wrapper { node_type, attrs }| {
        let attrs = if attrs.is_undefined() { Value::Null } else { attrs.clone() };
        Value::array(vec![node_type.name().clone().into(), attrs])
    })
}

fn step_map(ranges: &Value) -> StepMap {
    let numbers: Vec<i64> =
        ranges.as_array().unwrap_or_default().iter().filter_map(Value::as_int).collect();
    StepMap::new(numbers.as_chunks().0)
}

fn text_arg(value: &Value) -> Option<&[u16]> {
    value.as_str().map(|text| &text[..])
}

pub(crate) fn flag(value: &Value) -> bool {
    value.truthy()
}

struct Op<'a>(&'a Value);

impl<'a> Op<'a> {
    fn get(&self, name: &str) -> &'a Value {
        self.0.get(name)
    }

    fn int(&self, name: &str) -> Result<i64> {
        self.get(name).as_int().ok_or_else(|| Error::range(format!("No number {name}")))
    }

    fn index(&self, name: &str) -> Result<usize> {
        usize::try_from(self.int(name)?).map_err(|_| Error::range(format!("No index {name}")))
    }

    fn range(&self) -> Result<(i64, i64)> {
        Ok((self.int("from")?, self.int("to")?))
    }
}

impl Runner {
    pub fn new(schema: Schema, doc: &Value) -> Result<Runner> {
        Ok(Runner { schema, tr: Transform::new(schema.node_from_json(doc)?) })
    }

    pub fn run(&mut self, op: &Value) -> Value {
        let result = self.dispatch(&Op(op));
        attempt(result)
    }

    fn node_type(&self, name: &Value) -> Result<NodeType> {
        self.schema.node_type_units(&name.to_js_string())
    }

    fn mark(&self, json: &Value) -> Result<Mark> {
        Mark::from_json(self.schema, json)
    }

    fn marks(&self, json: &Value) -> Result<Marks> {
        Marks::from_json(self.schema, json.as_array().unwrap_or_default())
    }

    fn fragment(&self, json: &Value) -> Result<Fragment> {
        Fragment::from_json(self.schema, json)
    }

    fn slice(&self, json: &Value) -> Result<Slice> {
        Slice::from_json(self.schema, json)
    }

    fn step(&self, json: &Value) -> Result<Step> {
        Step::from_json(self.schema, json)
    }

    fn block_range(&self, op: &Op) -> Result<Option<NodeRange>> {
        let from = self.tr.doc.resolve(op.int("from")?)?;
        Ok(from.block_range(&self.tr.doc.resolve(op.int("to")?)?))
    }

    fn types_after(&self, op: &Op) -> Result<Option<Vec<Option<Wrapper>>>> {
        let Some(after) = op.get("typesAfter").as_array() else { return Ok(None) };
        let read = |after: &Value| {
            if !after.truthy() {
                return Ok(None);
            }
            let node_type = self.node_type(after.get("type"))?;
            Ok(Some(Wrapper { node_type, attrs: after.get("attrs").clone() }))
        };
        after.iter().map(read).collect::<Result<_>>().map(Some)
    }

    fn build_mapping(&self, parts: &Value) -> Mapping {
        let mut mapping = Mapping::default();
        for part in parts.as_array().unwrap_or_default() {
            let part = part.as_array().unwrap_or_default();
            let at = |i: usize| part.get(i).unwrap_or(&Value::Undefined);
            let mirror = at(2).as_int().map(|mirror| mirror as usize);
            match at(0).to_js_string().to_string_lossy().as_str() {
                "map" => mapping.append_map(step_map(at(1)), mirror),
                "mapInverted" => mapping.append_map(step_map(at(1)).invert(), mirror),
                "offset" => {
                    let offset = StepMap::offset(at(1).as_int().unwrap_or_default());
                    mapping.append_map(offset, None);
                }
                "mapping" => mapping.append_mapping(&self.build_mapping(at(1))),
                "sliced" => {
                    let range = at(2).as_array().unwrap_or_default();
                    let end = |i: usize| range[i].as_int().unwrap_or_default() as usize;
                    mapping.append_mapping(&self.build_mapping(at(1)).slice(end(0), end(1)));
                }
                "inverted" => mapping.append_mapping_inverted(&self.build_mapping(at(1))),
                _ => mapping.append_mapping(&self.tr.mapping),
            }
        }
        mapping
    }

    fn change(&mut self, run: impl FnOnce(&mut Runner) -> Result<Value>) -> Value {
        let before = self.tr.doc.clone();
        let first = self.tr.steps.len();
        let (error, value) = match run(self) {
            Ok(value) => (Value::Undefined, value),
            Err(error) => (failure(&error), Value::Undefined),
        };
        let same = self.tr.doc.ptr_eq(&before);
        let steps = &self.tr.steps[first..];
        Value::object([
            ("error", error),
            ("value", value),
            ("steps", list(steps, Step::to_json)),
            ("maps", list(steps, |step| map_json(&step.get_map()))),
            ("doc", if same { "same".into() } else { self.tr.doc.to_json() }),
            ("shared", if same { "same".into() } else { shared(&before, &self.tr.doc) }),
        ])
    }

    /// A change with nothing to say but what it did.
    fn edit(&mut self, run: impl FnOnce(&mut Runner) -> Result<()>) -> Value {
        self.change(|runner| run(runner).map(|()| Value::Undefined))
    }

    fn dispatch(&mut self, op: &Op) -> Result<Value> {
        let name = op.get("op").to_js_string().to_string_lossy();
        let schema = self.schema;
        Ok(match name.as_str() {
            "schema" => self.schema_json(),
            "match" => self.content_match(op)?,
            "parseContent" => {
                match_json(ContentMatch::parse(&op.get("expr").to_js_string(), schema.nodes())?)
            }
            "create" => {
                let node_type = self.node_type(op.get("type"))?;
                let attrs = op.get("attrs");
                let content = self.fragment(op.get("content"))?;
                let marks = self.marks(op.get("marks"))?;
                let (body, marks) = (|| Some(content.clone()), Some(&marks[..]));
                let made = |node: Result<Node>| attempt(node.map(|node| node.to_json()));
                let filled = node_type.create_and_fill(attrs, body(), marks);
                Value::object([
                    ("create", made(node_type.create(attrs, body(), marks))),
                    ("checked", made(node_type.create_checked(attrs, body(), marks))),
                    ("filled", attempt(filled.map(|node| node_json(node.as_ref())))),
                    ("valid", node_type.valid_content(&content).into()),
                ])
            }

            "json" => Value::object([
                ("doc", self.tr.doc.to_json()),
                ("text", units(self.tr.doc.debug_text())),
                ("size", self.tr.doc.content().size().into()),
            ]),
            "check" => self.tr.doc.check().map(|()| true.into())?,
            "resolve" => pos_json(&self.tr.doc.resolve(op.int("pos")?)?)?,
            "posAtIndex" => {
                let pos = self.tr.doc.resolve(op.int("pos")?)?;
                let depth = op.get("depth").as_int().unwrap_or(pos.depth());
                pos.pos_at_index(op.index("index")?, depth)?.into()
            }
            "pair" => self.pair(op)?,
            "slice" => {
                let (from, to) = op.range()?;
                slice_json(&self.tr.doc.slice_with(from, to, flag(op.get("parents")))?)
            }
            "cut" => {
                let (from, to) = op.range()?;
                self.tr.doc.cut(from, to)?.to_json()
            }
            "nodeAt" => {
                let (doc, pos) = (&self.tr.doc, op.int("pos")?);
                let node = doc.node_at(pos)?;
                let child = |(node, index, offset): (Option<Node>, usize, i64)| {
                    Value::array(vec![node_json(node.as_ref()), index.into(), offset.into()])
                };
                let (after, before) = (doc.child_after(pos)?, doc.child_before(pos)?);
                vec![node_json(node.as_ref()), child(after), child(before)].into()
            }
            "replace" => {
                let (from, to) = op.range()?;
                let result = self.tr.doc.replace(from, to, &self.slice(op.get("slice"))?)?;
                let shared = shared(&self.tr.doc, &result);
                Value::object([("doc", result.to_json()), ("shared", shared)])
            }
            "nodesBetween" => {
                let (from, to) = op.range()?;
                let skip = op.get("skip").as_str();
                let mut out = Vec::new();
                self.tr.doc.nodes_between(from, to, |node, pos, parent, index| {
                    let name = node.node_type().name();
                    out.push(Value::array(vec![
                        name.clone().into(),
                        pos.into(),
                        type_name(parent.map(Node::node_type)),
                        index.into(),
                    ]));
                    Some(name) != skip
                })?;
                out.into()
            }
            "text" => {
                let (from, to) = op.range()?;
                let doc = &self.tr.doc;
                let leaf = text_arg(op.get("leaf")).map_or(LeafText::Spec, LeafText::Text);
                let node = doc.node_at(from)?;
                let node = node.as_ref();
                let own = node.filter(|node| node.is_text());
                let own = own.map(|node| node.text_between(1, to, None, LeafText::Spec));
                let mut out = vec![
                    units(doc.text_between(from, to, text_arg(op.get("separator")), leaf)?),
                    units(doc.text_content()?),
                    node.map(Node::text_content).transpose()?.map(units).into(),
                    own.transpose()?.map(units).into(),
                ];
                for child in doc.children() {
                    out.push(units(child.text_content()?));
                }
                out.into()
            }
            "rangeHasMark" => {
                let mark = self.mark(op.get("mark"))?;
                let ((from, to), doc) = (op.range()?, &self.tr.doc);
                let has_type = doc.range_has_mark_type(from, to, mark.mark_type());
                vec![doc.range_has_mark(from, to, &mark)?.into(), has_type?.into()].into()
            }
            "diff" => {
                let doc = &self.tr.doc;
                let other = schema.node_from_json(op.get("other"))?;
                let end = doc.content().find_diff_end(other.content())?;
                let end = end.map(|(a, b)| Value::object([("a", a.into()), ("b", b.into())]));
                Value::object([
                    ("eq", (*doc == other).into()),
                    ("start", doc.content().find_diff_start(other.content())?.into()),
                    ("end", end.into()),
                    ("append", (other.is_leaf() || doc.can_append(&other)?).into()),
                ])
            }
            "diffBefore" => {
                let (doc, before) = (&self.tr.doc, self.tr.before());
                let end = before.content().find_diff_end(doc.content())?;
                let end = end.map(|(a, b)| Value::object([("a", a.into()), ("b", b.into())]));
                Value::object([
                    ("eq", (doc == before).into()),
                    ("start", before.content().find_diff_start(doc.content())?.into()),
                    ("end", end.into()),
                ])
            }
            "canReplace" => {
                let pos = self.tr.doc.resolve(op.int("pos")?)?;
                let parent = pos.parent();
                let count = parent.child_count();
                let from = op.index("start")?.min(count);
                let to = op.index("end")?.max(from).min(count);
                let content = self.fragment(op.get("content"))?;
                let size = content.child_count();
                let mut out = vec![
                    parent.can_replace(from, to, &content)?.into(),
                    parent.can_replace_part(from, to, &content, size.min(1), size)?.into(),
                ];
                for node_type in schema.nodes() {
                    let marks = self.marks(op.get("marks"))?;
                    let fits = parent.can_replace_with(from, to, *node_type, Some(&marks))?;
                    out.push(fits.into());
                }
                out.into()
            }
            "markSet" => self.mark_set(op)?,
            "sliceOps" => {
                let slice = self.slice(op.get("slice"))?;
                let (at, until) = (op.int("at")?, op.int("until")?);
                let inserted = || {
                    let inserted = slice.insert_at(at, &self.fragment(op.get("insert"))?)?;
                    Ok(inserted.map_or(Value::Null, |slice| slice_json(&slice)))
                };
                let text = format!("({},{})", slice.open_start, slice.open_end);
                let mut debug = slice.content.debug_text();
                debug.extend(text.encode_utf16());
                let again = self.slice(op.get("slice"))?.content;
                let open = Slice::max_open(slice.content.clone(), true);
                let eq = list([&slice, &open], |other| {
                    let again = again.clone();
                    (slice == Slice::new(again, other.open_start, other.open_end)).into()
                });
                Value::object([
                    ("json", slice.to_json()),
                    ("eq", eq),
                    ("text", units(debug)),
                    ("open", slice_json(&open)),
                    ("openIsolating", slice_json(&Slice::max_open(slice.content.clone(), false))),
                    ("inserted", attempt(inserted())),
                    ("removed", attempt(slice.remove_between(at, until).map(|s| slice_json(&s)))),
                ])
            }

            "step" => {
                let step = self.step(op.get("step"))?;
                let inverted = step.invert(&self.tr.doc).map(|step| step.to_json());
                Value::object([
                    ("json", step.to_json()),
                    ("inverted", attempt(inverted)),
                    (
                        "result",
                        self.change(|runner| Ok(runner.tr.maybe_step(step)?.failed().into())),
                    ),
                ])
            }
            "rebase" => self.rebase(op)?,
            "rebaseOver" => {
                let doc = &self.tr.doc;
                let over = self.step(op.get("over"))?;
                let mapped = self.step(op.get("step"))?.map(&over.get_map());
                let other = over.apply(doc)?;
                let json = mapped.as_ref().map(Step::to_json).into();
                match (mapped, other.doc()) {
                    (Some(mapped), Some(doc)) => {
                        let result = mapped.apply(doc)?;
                        let failed = result.failed().into();
                        vec![json, other.failed().into(), failed, node_json(result.doc())].into()
                    }
                    _ => vec![json, other.failed().into()].into(),
                }
            }
            "merge" => {
                let first = self.step(op.get("first"))?;
                let second = self.step(op.get("second"))?;
                let json = |step: Option<Step>| Value::from(step.map(|step| step.to_json()));
                vec![json(first.merge(&second)), json(second.merge(&first))].into()
            }
            "mergeLast" => list(self.tr.steps.windows(2), |pair| {
                pair[0].merge(&pair[1]).map(|step| step.to_json()).into()
            }),
            "invertAll" => {
                let mut back = Transform::new(self.tr.doc.clone());
                let mut steps = Vec::new();
                for (step, doc) in self.tr.steps.iter().zip(&self.tr.docs).rev() {
                    let inverted = step.invert(doc)?;
                    steps.push(inverted.to_json());
                    back.step(inverted)?;
                }
                let eq = back.doc == *self.tr.before();
                Value::object([
                    ("steps", steps.into()),
                    ("doc", back.doc.to_json()),
                    ("eq", eq.into()),
                ])
            }
            "mapping" => mapping_json(&self.build_mapping(op.get("parts")), op.get("positions")),
            "invertMapping" => {
                mapping_json(&self.build_mapping(op.get("parts")).invert(), op.get("positions"))
            }
            "stepMap" => {
                let mut map = step_map(op.get("ranges"));
                if flag(op.get("inverted")) {
                    map = map.invert();
                }
                let mut ranges = Vec::new();
                map.for_each(|a, b, c, d| {
                    ranges.push(Value::array(vec![a.into(), b.into(), c.into(), d.into()]));
                });
                let results = list(op.get("positions").as_array().unwrap_or_default(), |pos| {
                    let pos = pos.as_int().unwrap_or_default();
                    list([-1, 1], |assoc| {
                        let result = map.map_result(pos, assoc);
                        let recover = result.recover;
                        Value::array(vec![
                            result_json(&result),
                            recover.and_then(|recover| map.recover(recover)).into(),
                            recover.map(|recover| map.touches(pos, recover)).into(),
                        ])
                    })
                });
                let text = map.debug_text().as_str().into();
                Value::object([("ranges", ranges.into()), ("text", text), ("results", results)])
            }
            "changedRange" => self
                .tr
                .changed_range()
                .map(|(from, to)| Value::object([("from", from.into()), ("to", to.into())]))
                .into(),
            "replaceStep" => {
                let (from, to) = op.range()?;
                let slice = self.slice(op.get("slice"))?;
                replace_step(&self.tr.doc, from, to, &slice)?.map(|step| step.to_json()).into()
            }
            "points" => self.points(op)?,
            "wrappings" => {
                let Some(range) = self.block_range(op)? else { return Ok(Value::Null) };
                let lift = lift_target(&range)?;
                let mut wrap = Vec::new();
                for node_type in schema.nodes() {
                    let found = find_wrapping(&range, *node_type, &Value::Null)?;
                    wrap.push(wrappers_json(found.as_deref()));
                }
                Value::object([("lift", lift.into()), ("wrap", wrap.into())])
            }
            _ => return self.dispatch_change(&name, op),
        })
    }

    fn dispatch_change(&mut self, name: &str, op: &Op) -> Result<Value> {
        let int = |name| op.int(name);
        let range = op.range();
        let content = |r: &Runner| r.fragment(op.get("content"));
        Ok(match name {
            "trReplace" => self.edit(|r| {
                let (from, to) = range?;
                let slice = r.slice(op.get("slice"))?;
                r.tr.replace(from, to, &slice)
            }),
            "replaceWith" => self.edit(|r| {
                let (from, to) = range?;
                let content = content(r)?;
                r.tr.replace_with(from, to, content)
            }),
            "replaceRange" => self.edit(|r| {
                let (from, to) = range?;
                let slice = r.slice(op.get("slice"))?;
                r.tr.replace_range(from, to, &slice)
            }),
            "replaceRangeWith" => self.edit(|r| {
                let (from, to) = range?;
                let node = r.schema.node_from_json(op.get("node"))?;
                r.tr.replace_range_with(from, to, node)
            }),
            "delete" => self.edit(|r| {
                let (from, to) = range?;
                r.tr.delete(from, to)
            }),
            "deleteRange" => self.edit(|r| {
                let (from, to) = range?;
                r.tr.delete_range(from, to)
            }),
            "insert" => self.edit(|r| {
                let content = content(r)?;
                r.tr.insert(int("pos")?, content)
            }),
            "lift" => self.change(|r| {
                let Some(range) = r.block_range(op)? else { return Ok("no range".into()) };
                let target = lift_target(&range)?;
                if let Some(depth) = op.get("target").as_int().or(target) {
                    r.tr.lift(&range, depth)?;
                }
                Ok(target.into())
            }),
            "wrap" => self.change(|r| {
                let Some(range) = r.block_range(op)? else { return Ok("no range".into()) };
                let wrapper = Wrapper {
                    node_type: r.node_type(op.get("type"))?,
                    attrs: op.get("attrs").clone(),
                };
                let found = find_wrapping(&range, wrapper.node_type, &wrapper.attrs)?;
                if flag(op.get("force")) {
                    r.tr.wrap(&range, &[wrapper])?;
                } else if let Some(found) = &found {
                    r.tr.wrap(&range, found)?;
                }
                Ok(wrappers_json(found.as_deref()))
            }),
            "setBlockType" => self.edit(|r| {
                let (from, to) = range?;
                let node_type = r.node_type(op.get("type"))?;
                let attrs = op.get("attrs");
                let merged = |node: &Node| {
                    let mut merged: Object = (**node.attrs()).clone();
                    for (key, value) in attrs.as_object().into_iter().flat_map(|a| a.iter()) {
                        merged.set(key.clone(), value.clone());
                    }
                    Value::Object(Arc::new(merged))
                };
                let keep = flag(op.get("keepAttrs"));
                let attrs = if keep { BlockAttrs::From(&merged) } else { BlockAttrs::Same(attrs) };
                r.tr.set_block_type(from, to, node_type, attrs)
            }),
            "setNodeMarkup" => self.edit(|r| {
                let name = op.get("type");
                let node_type = if name.truthy() { Some(r.node_type(name)?) } else { None };
                let marks = op.get("marks");
                let marks = if marks.truthy() { Some(r.marks(marks)?) } else { None };
                r.tr.set_node_markup(int("pos")?, node_type, op.get("attrs"), marks.as_deref())
            }),
            "setNodeAttribute" => self.edit(|r| {
                let attr = op.get("attr").to_js_string();
                r.tr.set_node_attribute(int("pos")?, attr, op.get("value").clone())
            }),
            "setDocAttribute" => self.edit(|r| {
                r.tr.set_doc_attribute(op.get("attr").to_js_string(), op.get("value").clone())
            }),
            "addNodeMark" => self.edit(|r| {
                let mark = r.mark(op.get("mark"))?;
                r.tr.add_node_mark(int("pos")?, &mark)
            }),
            "removeNodeMark" => self.edit(|r| {
                let mark = r.mark(op.get("mark"))?;
                let by_type = flag(op.get("byType"));
                let selector = if by_type {
                    MarkSelector::Type(mark.mark_type())
                } else {
                    MarkSelector::Mark(&mark)
                };
                r.tr.remove_node_mark(int("pos")?, selector)
            }),
            "split" => self.change(|r| {
                let after = r.types_after(op)?;
                let (pos, depth) = (int("pos")?, int("depth")?);
                let can = can_split(&r.tr.doc, pos, depth, after.as_deref())?;
                if can || flag(op.get("force")) {
                    r.tr.split(pos, depth, after.as_deref())?;
                }
                Ok(can.into())
            }),
            "join" => self.change(|r| {
                let pos = int("pos")?;
                let can = can_join(&r.tr.doc, pos)?;
                if can || flag(op.get("force")) {
                    r.tr.join(pos, int("depth")?)?;
                }
                Ok(can.into())
            }),
            "addMark" => self.edit(|r| {
                let mark = r.mark(op.get("mark"))?;
                let (from, to) = range?;
                r.tr.add_mark(from, to, &mark)
            }),
            "removeMark" => self.edit(|r| {
                let mark = op.get("mark");
                let mark = if mark.truthy() { Some(r.mark(mark)?) } else { None };
                let selector = match &mark {
                    None => MarkSelector::All,
                    Some(mark) if flag(op.get("byType")) => MarkSelector::Type(mark.mark_type()),
                    Some(mark) => MarkSelector::Mark(mark),
                };
                let (from, to) = range?;
                r.tr.remove_mark(from, to, selector)
            }),
            "clearIncompatible" => self.edit(|r| {
                let node_type = r.node_type(op.get("type"))?;
                r.tr.clear_incompatible(int("pos")?, node_type, None)
            }),
            _ => return Err(Error::new(ErrorKind::Other, format!("No operation {name}"))),
        })
    }

    fn schema_json(&self) -> Value {
        let schema = self.schema;
        let nodes = list(schema.nodes(), |node_type| {
            let own = *node_type;
            let flags = [
                own.is_block(),
                own.is_text(),
                own.is_inline(),
                own.is_textblock(),
                own.is_leaf(),
                own.is_atom(),
                own.inline_content(),
                own.has_required_attrs(),
            ];
            let compatible = schema.nodes().iter().filter(|other| own.compatible_content(**other));
            let compatible: Vec<_> = compatible.copied().collect();
            let marks = own.mark_set().map(|set| list(set, |mark| mark.name().clone().into()));
            Value::object([
                ("name", own.name().clone().into()),
                ("match", match_json(own.content_match())),
                ("flags", list(flags, Value::from)),
                ("whitespace", own.whitespace().clone().into()),
                ("marks", marks.into()),
                ("attrs", own.default_attrs().cloned().into()),
                ("compatible", names(&compatible)),
            ])
        });
        let marks = list(schema.marks(), |mark_type| {
            let excluded = schema.marks().iter().filter(|other| mark_type.excludes(**other));
            Value::object([
                ("name", mark_type.name().clone().into()),
                ("excludes", list(excluded, |other| other.name().clone().into())),
                ("attrs", mark_type.instance().map(|mark| mark.attrs().clone()).into()),
            ])
        });
        Value::object([
            ("nodes", nodes),
            ("marks", marks),
            ("top", schema.top_node_type().name().clone().into()),
            ("linebreak", type_name(schema.linebreak_replacement())),
        ])
    }

    fn content_match(&self, op: &Op) -> Result<Value> {
        let start = self.node_type(op.get("type"))?.content_match();
        let content = self.fragment(op.get("content"))?;
        let Some(state) = start.match_fragment(&content, 0, content.child_count())? else {
            return Ok(Value::Null);
        };
        let after = self.fragment(op.get("after"))?;
        let from = op.index("start")?.min(after.child_count());
        let fill = |to_end| -> Result<Value> {
            let filled = state.fill_before(&after, to_end, from)?;
            Ok(filled.map(|fragment| fragment_json(&fragment)).into())
        };
        let index = start.states().iter().position(|other| *other == state);
        Ok(Value::object([
            ("state", index.into()),
            ("validEnd", state.valid_end().into()),
            ("defaultType", type_name(state.default_type())),
            ("fill", fill(false)?),
            ("fillToEnd", fill(true)?),
            (
                "wrapping",
                list(self.schema.nodes(), |node_type| {
                    state.find_wrapping(*node_type).map(|types| names(&types)).into()
                }),
            ),
        ]))
    }

    fn pair(&self, op: &Op) -> Result<Value> {
        let (from_pos, to_pos) = op.range()?;
        let from = self.tr.doc.resolve(from_pos)?;
        let to = self.tr.doc.resolve(to_pos)?;
        let range = match from.block_range(&to) {
            None => Value::Null,
            Some(range) => Value::array(vec![
                range.depth.into(),
                range.start()?.into(),
                range.end()?.into(),
                range.start_index()?.into(),
                range.end_index()?.into(),
                range.parent()?.node_type().name().clone().into(),
            ]),
        };
        Ok(Value::object([
            ("sharedDepth", from.shared_depth(to_pos).into()),
            ("sameParent", from.same_parent(&to).into()),
            ("max", from.max(&to).pos().into()),
            ("min", from.min(&to).pos().into()),
            ("marksAcross", from.marks_across(&to).map(|marks| marks.to_json()).into()),
            ("range", range),
        ]))
    }

    fn mark_set(&self, op: &Op) -> Result<Value> {
        let marks = self.marks(op.get("marks"))?;
        let set = marks.iter().fold(Marks::none(), |set, mark| mark.add_to_set(&set));
        let mark = self.mark(op.get("mark"))?;
        let mark_type = mark.mark_type();
        let added = mark.add_to_set(&set);
        let removed = mark.remove_from_set(&set);
        let is_in = [mark.is_in_set(&set), mark_type.is_in_set(&set).is_some()];
        Ok(Value::object([
            ("set", set.to_json()),
            ("sorted", Marks::set_from(Some(&marks)).to_json()),
            ("added", added.to_json()),
            ("addedSame", added.ptr_eq(&set).into()),
            ("removed", removed.to_json()),
            ("removedSame", removed.ptr_eq(&set).into()),
            ("removedType", mark_type.remove_from_set(&set).to_json()),
            ("isIn", list(is_in, Value::from)),
            ("sameSet", set.same_set(&marks).into()),
            (
                "allowed",
                list(self.schema.nodes(), |node_type| {
                    let allowed = node_type.allowed_marks(&set).to_json();
                    Value::array(vec![node_type.allows_marks(&set).into(), allowed])
                }),
            ),
        ]))
    }

    fn rebase(&self, op: &Op) -> Result<Value> {
        let tr = &self.tr;
        let from = tr.steps.len().saturating_sub(op.index("back")?);
        let base = tr.docs.get(from).unwrap_or(&tr.doc);
        let step = self.step(op.get("step"))?;
        let Some(mapped) = step.map(&tr.mapping.slice_from(from)) else {
            return Ok(Value::Null);
        };
        let result = mapped.apply(&tr.doc)?;
        let applied = step.apply(base)?;
        let base = applied.failed().map_or_else(|| node_json(applied.doc()), Value::from);
        Ok(Value::object([
            ("step", mapped.to_json()),
            ("failed", result.failed().into()),
            ("doc", node_json(result.doc())),
            ("base", base),
        ]))
    }

    fn points(&self, op: &Op) -> Result<Value> {
        let (doc, pos) = (&self.tr.doc, op.int("pos")?);
        let slice = self.slice(op.get("slice"))?;
        let mut insert = Vec::new();
        for node_type in self.schema.nodes() {
            insert.push(insert_point(doc, pos, *node_type)?.into());
        }
        let join = vec![join_point(doc, pos, -1)?.into(), join_point(doc, pos, 1)?.into()];
        let can_join = can_join(doc, pos)?;
        let mut splits = Vec::new();
        for depth in 1..=3 {
            splits.push(can_split(doc, pos, depth, None)?.into());
        }
        Ok(Value::object([
            ("insert", insert.into()),
            ("join", join.into()),
            ("canJoin", can_join.into()),
            ("canSplit", splits.into()),
            ("drop", drop_point(doc, pos, &slice)?.into()),
        ]))
    }
}
