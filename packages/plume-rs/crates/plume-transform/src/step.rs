use std::fmt;
use std::sync::Arc;

use plume_model::{
    Error, ErrorKind, Fragment, Mark, Node, Object, Result, Schema, Slice, Str, Value,
};

use crate::map::{Mappable, StepMap, number};

/// What applying a step gives: a document, or why it does not apply.
#[derive(Clone, Debug)]
pub enum StepResult {
    Ok(Node),
    Failed(String),
}

impl StepResult {
    fn fail(message: &str) -> Result<StepResult> {
        Ok(StepResult::Failed(message.into()))
    }

    fn from_replace(doc: &Node, from: i64, to: i64, slice: &Slice) -> Result<StepResult> {
        match doc.replace(from, to, slice) {
            Ok(doc) => Ok(StepResult::Ok(doc)),
            Err(error) if error.kind() == ErrorKind::Replace => {
                Ok(StepResult::Failed(error.message().into()))
            }
            Err(error) => Err(error),
        }
    }

    pub fn doc(&self) -> Option<&Node> {
        if let StepResult::Ok(doc) = self { Some(doc) } else { None }
    }

    pub fn failed(&self) -> Option<&str> {
        if let StepResult::Failed(message) = self { Some(message) } else { None }
    }
}

#[derive(Clone)]
pub struct ReplaceStep {
    pub from: i64,
    pub to: i64,
    pub slice: Slice,
    /// Fail when the replaced range holds more than closing and opening tokens.
    pub structure: bool,
}

/// Replaces a range but keeps the part between `gap_from` and `gap_to`, which moves into the
/// slice at `insert`.
#[derive(Clone)]
pub struct ReplaceAroundStep {
    pub from: i64,
    pub to: i64,
    pub gap_from: i64,
    pub gap_to: i64,
    pub slice: Slice,
    pub insert: i64,
    pub structure: bool,
}

#[derive(Clone)]
pub enum Step {
    Replace(ReplaceStep),
    ReplaceAround(ReplaceAroundStep),
    AddMark {
        from: i64,
        to: i64,
        mark: Mark,
    },
    RemoveMark {
        from: i64,
        to: i64,
        mark: Mark,
    },
    /// Add and remove mark steps that are one step, as the inverse of adding a mark can be.
    MarkSet(Vec<Step>),
    AddNodeMark {
        pos: i64,
        mark: Mark,
    },
    RemoveNodeMark {
        pos: i64,
        mark: Mark,
    },
    Attr {
        pos: i64,
        attr: Str,
        value: Value,
    },
    DocAttr {
        attr: Str,
        value: Value,
    },
}

impl From<ReplaceStep> for Step {
    fn from(step: ReplaceStep) -> Step {
        Step::Replace(step)
    }
}

impl From<ReplaceAroundStep> for Step {
    fn from(step: ReplaceAroundStep) -> Step {
        Step::ReplaceAround(step)
    }
}

impl ReplaceStep {
    pub fn new(from: i64, to: i64, slice: Slice) -> ReplaceStep {
        ReplaceStep { from, to, slice, structure: false }
    }

    pub fn structure(from: i64, to: i64, slice: Slice) -> ReplaceStep {
        ReplaceStep { from, to, slice, structure: true }
    }

    fn merge(&self, other: &ReplaceStep) -> Option<ReplaceStep> {
        if other.structure || self.structure {
            return None;
        }
        let both = |first: &Slice, second: &Slice| {
            if self.slice.size() + other.slice.size() == 0 {
                return Slice::empty();
            }
            Slice::new(first.content.append(&second.content), first.open_start, second.open_end)
        };
        if self.from + self.slice.size() == other.from
            && self.slice.open_end == 0
            && other.slice.open_start == 0
        {
            let slice = both(&self.slice, &other.slice);
            Some(ReplaceStep::new(self.from, self.to + (other.to - other.from), slice))
        } else if other.to == self.from && self.slice.open_start == 0 && other.slice.open_end == 0 {
            Some(ReplaceStep::new(other.from, self.to, both(&other.slice, &self.slice)))
        } else {
            None
        }
    }
}

impl ReplaceAroundStep {
    fn apply(&self, doc: &Node) -> Result<StepResult> {
        if self.structure
            && (content_between(doc, self.from, self.gap_from)?
                || content_between(doc, self.gap_to, self.to)?)
        {
            return StepResult::fail("Structure gap-replace would overwrite content");
        }
        let gap = doc.slice(self.gap_from, self.gap_to)?;
        if gap.open_start != 0 || gap.open_end != 0 {
            return StepResult::fail("Gap is not a flat range");
        }
        match self.slice.insert_at(self.insert, &gap.content)? {
            None => StepResult::fail("Content does not fit in gap"),
            Some(inserted) => StepResult::from_replace(doc, self.from, self.to, &inserted),
        }
    }

    fn invert(&self, doc: &Node) -> Result<ReplaceAroundStep> {
        let gap = self.gap_to - self.gap_from;
        let replaced = doc.slice(self.from, self.to)?;
        Ok(ReplaceAroundStep {
            from: self.from,
            to: self.from + self.slice.size() + gap,
            gap_from: self.from + self.insert,
            gap_to: self.from + self.insert + gap,
            slice: replaced.remove_between(self.gap_from - self.from, self.gap_to - self.from)?,
            insert: self.gap_from - self.from,
            structure: self.structure,
        })
    }

    fn map(&self, mapping: &dyn Mappable) -> Option<ReplaceAroundStep> {
        let from = mapping.map_result(self.from, 1);
        let to = mapping.map_result(self.to, -1);
        let gap_from =
            if self.from == self.gap_from { from.pos } else { mapping.map(self.gap_from, -1) };
        let gap_to = if self.to == self.gap_to { to.pos } else { mapping.map(self.gap_to, 1) };
        if (from.deleted_across() && to.deleted_across())
            || gap_from < from.pos
            || gap_to > to.pos
            || gap_from > gap_to
        {
            return None;
        }
        Some(ReplaceAroundStep { from: from.pos, to: to.pos, gap_from, gap_to, ..self.clone() })
    }
}

/// Whether there is more than closing and then opening tokens between two positions.
fn content_between(doc: &Node, from: i64, to: i64) -> Result<bool> {
    let pos = doc.resolve(from)?;
    let mut dist = to - from;
    let mut depth = pos.depth();
    while dist > 0 && depth > 0 && pos.index_after(depth)? == pos.node(depth)?.child_count() {
        depth -= 1;
        dist -= 1;
    }
    if dist > 0 {
        let mut next = pos.node(depth)?.maybe_child(pos.index_after(depth)?);
        while dist > 0 {
            match next {
                Some(node) if !node.is_leaf() => next = node.first_child(),
                _ => return Ok(true),
            }
            dist -= 1;
        }
    }
    Ok(false)
}

fn map_fragment(fragment: &Fragment, parent: &Node, f: &impl Fn(&Node, &Node) -> Node) -> Fragment {
    let map = |child: &Node| {
        let mut child = child.clone();
        if child.content().size() != 0 {
            child = child.copy(map_fragment(child.content(), &child, f));
        }
        if child.is_inline() { f(&child, parent) } else { child }
    };
    Fragment::from_nodes(fragment.children().iter().map(map).collect())
}

/// `pushMarkStep`: a mark step that goes on where the last one ends becomes one with it.
pub(crate) fn push_mark_step(add: bool, from: i64, to: i64, mark: &Mark, target: &mut Vec<Step>) {
    match target.last_mut() {
        Some(Step::AddMark { to: end, mark: last, .. }) if add && *end == from && last == mark => {
            *end = to;
        }
        Some(Step::RemoveMark { to: end, mark: last, .. })
            if !add && *end == from && last == mark =>
        {
            *end = to;
        }
        _ if add => target.push(Step::AddMark { from, to, mark: mark.clone() }),
        _ => target.push(Step::RemoveMark { from, to, mark: mark.clone() }),
    }
}

fn mark_steps(mut steps: Vec<Step>) -> Step {
    if steps.len() == 1 { steps.remove(0) } else { Step::MarkSet(steps) }
}

/// The node at `pos` made again with other attributes or marks, by replacing its opening token.
fn update_node(doc: &Node, pos: i64, node: &Node, updated: Node) -> Result<StepResult> {
    let open_end = i64::from(!node.is_leaf());
    StepResult::from_replace(doc, pos, pos + 1, &Slice::new(updated.into(), 0, open_end))
}

fn with_attr(node: &Node, attr: &Str, value: &Value) -> Value {
    let mut attrs: Object = (**node.attrs()).clone();
    attrs.set(attr.clone(), value.clone());
    Value::Object(Arc::new(attrs))
}

fn attr_of(node: &Node, attr: &Str) -> Value {
    node.attrs().get(attr).cloned().unwrap_or_default()
}

impl Step {
    pub fn apply(&self, doc: &Node) -> Result<StepResult> {
        match self {
            Step::Replace(ReplaceStep { from, to, slice, structure }) => {
                if *structure && content_between(doc, *from, *to)? {
                    return StepResult::fail("Structure replace would overwrite content");
                }
                StepResult::from_replace(doc, *from, *to, slice)
            }
            Step::ReplaceAround(step) => step.apply(doc),
            Step::AddMark { from, to, mark } => {
                let old = doc.slice(*from, *to)?;
                let start = doc.resolve(*from)?;
                let parent = start.node(start.shared_depth(*to))?;
                let content = map_fragment(&old.content, parent, &|node, parent| {
                    if !node.is_atom() || !parent.node_type().allows_mark_type(mark.mark_type()) {
                        return node.clone();
                    }
                    node.mark(mark.add_to_set(node.marks()))
                });
                let slice = Slice::new(content, old.open_start, old.open_end);
                StepResult::from_replace(doc, *from, *to, &slice)
            }
            Step::RemoveMark { from, to, mark } => {
                let old = doc.slice(*from, *to)?;
                let content = map_fragment(&old.content, doc, &|node, _| {
                    node.mark(mark.remove_from_set(node.marks()))
                });
                let slice = Slice::new(content, old.open_start, old.open_end);
                StepResult::from_replace(doc, *from, *to, &slice)
            }
            Step::MarkSet(steps) => {
                let mut doc = doc.clone();
                for step in steps {
                    match step.apply(&doc)? {
                        StepResult::Ok(next) => doc = next,
                        failed @ StepResult::Failed(_) => return Ok(failed),
                    }
                }
                Ok(StepResult::Ok(doc))
            }
            Step::AddNodeMark { pos, mark } | Step::RemoveNodeMark { pos, mark } => {
                let Some(node) = doc.node_at(*pos)? else {
                    return StepResult::fail("No node at mark step's position");
                };
                let marks = if matches!(self, Step::AddNodeMark { .. }) {
                    mark.add_to_set(node.marks())
                } else {
                    mark.remove_from_set(node.marks())
                };
                let attrs = Value::Object(node.attrs().clone());
                let updated = node.node_type().create(&attrs, None, Some(&marks))?;
                update_node(doc, *pos, &node, updated)
            }
            Step::Attr { pos, attr, value } => {
                let Some(node) = doc.node_at(*pos)? else {
                    return StepResult::fail("No node at attribute step's position");
                };
                let attrs = with_attr(&node, attr, value);
                let updated = node.node_type().create(&attrs, None, Some(node.marks()))?;
                update_node(doc, *pos, &node, updated)
            }
            Step::DocAttr { attr, value } => {
                let attrs = with_attr(doc, attr, value);
                let content = Some(doc.content().clone());
                Ok(StepResult::Ok(doc.node_type().create(&attrs, content, Some(doc.marks()))?))
            }
        }
    }

    pub fn get_map(&self) -> StepMap {
        match self {
            Step::Replace(ReplaceStep { from, to, slice, .. }) => {
                StepMap::new(&[[*from, to - from, slice.size()]])
            }
            Step::ReplaceAround(step) => StepMap::new(&[
                [step.from, step.gap_from - step.from, step.insert],
                [step.gap_to, step.to - step.gap_to, step.slice.size() - step.insert],
            ]),
            _ => StepMap::empty(),
        }
    }

    /// The step that undoes this one. `doc` is the document before this step.
    pub fn invert(&self, doc: &Node) -> Result<Step> {
        Ok(match self {
            Step::Replace(ReplaceStep { from, to, slice, .. }) => {
                ReplaceStep::new(*from, from + slice.size(), doc.slice(*from, *to)?).into()
            }
            Step::ReplaceAround(step) => step.invert(doc)?.into(),
            Step::AddMark { from, to, mark } => {
                let mut steps = Vec::new();
                doc.nodes_between(*from, *to, |node, pos, _, _| {
                    if node.is_inline() && node.is_atom() {
                        let added = mark.add_to_set(node.marks());
                        if !added.same_set(node.marks()) {
                            let from = pos.max(*from);
                            let to = (pos + node.node_size()).min(*to);
                            push_mark_step(false, from, to, mark, &mut steps);
                            for old in node.marks().iter().filter(|old| !old.is_in_set(&added)) {
                                push_mark_step(true, from, to, old, &mut steps);
                            }
                        }
                    }
                    true
                })?;
                mark_steps(steps)
            }
            Step::RemoveMark { from, to, mark } => {
                let mut steps = Vec::new();
                doc.nodes_between(*from, *to, |node, pos, _, _| {
                    if node.is_inline() && node.is_atom() && mark.is_in_set(node.marks()) {
                        let end = (pos + node.node_size()).min(*to);
                        push_mark_step(true, pos.max(*from), end, mark, &mut steps);
                    }
                    true
                })?;
                mark_steps(steps)
            }
            Step::MarkSet(steps) => {
                let mut inverted = Vec::new();
                for step in steps {
                    match step.invert(doc)? {
                        Step::MarkSet(steps) => inverted.extend(steps),
                        step => inverted.push(step),
                    }
                }
                Step::MarkSet(inverted)
            }
            Step::AddNodeMark { pos, mark } => {
                if let Some(node) = doc.node_at(*pos)? {
                    let new_set = mark.add_to_set(node.marks());
                    if new_set.len() == node.marks().len() {
                        let lost = node.marks().iter().find(|old| !old.is_in_set(&new_set));
                        let mark = lost.unwrap_or(mark).clone();
                        return Ok(Step::AddNodeMark { pos: *pos, mark });
                    }
                }
                Step::RemoveNodeMark { pos: *pos, mark: mark.clone() }
            }
            Step::RemoveNodeMark { pos, mark } => match doc.node_at(*pos)? {
                Some(node) if mark.is_in_set(node.marks()) => {
                    Step::AddNodeMark { pos: *pos, mark: mark.clone() }
                }
                _ => self.clone(),
            },
            Step::Attr { pos, attr, .. } => {
                let node = doc.node_at(*pos)?.ok_or_else(|| Error::missing("a node"))?;
                Step::Attr { pos: *pos, attr: attr.clone(), value: attr_of(&node, attr) }
            }
            Step::DocAttr { attr, .. } => {
                Step::DocAttr { attr: attr.clone(), value: attr_of(doc, attr) }
            }
        })
    }

    /// The step with its positions mapped, or none when what it changes is gone.
    pub fn map(&self, mapping: &dyn Mappable) -> Option<Step> {
        let range = |from: i64, to: i64| {
            let (from, to) = (mapping.map(from, 1), mapping.map(to, -1));
            (from < to).then_some((from, to))
        };
        let at = |pos: i64| {
            let result = mapping.map_result(pos, 1);
            (!result.deleted_after()).then_some(result.pos)
        };
        Some(match self {
            Step::Replace(step) => {
                let to = mapping.map_result(step.to, -1);
                let from = mapping.map_result(step.from, 1);
                if from.deleted_across() && to.deleted_across() {
                    return None;
                }
                let to = from.pos.max(to.pos);
                Step::Replace(ReplaceStep { from: from.pos, to, ..step.clone() })
            }
            Step::ReplaceAround(step) => step.map(mapping)?.into(),
            Step::AddMark { from, to, mark } => {
                let (from, to) = range(*from, *to)?;
                Step::AddMark { from, to, mark: mark.clone() }
            }
            Step::RemoveMark { from, to, mark } => {
                let (from, to) = range(*from, *to)?;
                Step::RemoveMark { from, to, mark: mark.clone() }
            }
            Step::MarkSet(steps) => {
                let steps: Vec<Step> = steps.iter().filter_map(|step| step.map(mapping)).collect();
                if steps.is_empty() {
                    return None;
                }
                Step::MarkSet(steps)
            }
            Step::AddNodeMark { pos, mark } => {
                Step::AddNodeMark { pos: at(*pos)?, mark: mark.clone() }
            }
            Step::RemoveNodeMark { pos, mark } => {
                Step::RemoveNodeMark { pos: at(*pos)?, mark: mark.clone() }
            }
            Step::Attr { pos, attr, value } => {
                Step::Attr { pos: at(*pos)?, attr: attr.clone(), value: value.clone() }
            }
            Step::DocAttr { .. } => self.clone(),
        })
    }

    /// One step for this one and the one after it, when there is such a step.
    pub fn merge(&self, other: &Step) -> Option<Step> {
        match (self, other) {
            (Step::Replace(a), Step::Replace(b)) => a.merge(b).map(Step::Replace),
            (
                Step::AddMark { from, to, mark },
                Step::AddMark { from: other_from, to: other_to, mark: other_mark },
            ) if other_mark == mark && from <= other_to && to >= other_from => {
                let (from, to) = (*from.min(other_from), *to.max(other_to));
                Some(Step::AddMark { from, to, mark: mark.clone() })
            }
            (
                Step::RemoveMark { from, to, mark },
                Step::RemoveMark { from: other_from, to: other_to, mark: other_mark },
            ) if other_mark == mark && from <= other_to && to >= other_from => {
                let (from, to) = (*from.min(other_from), *to.max(other_to));
                Some(Step::RemoveMark { from, to, mark: mark.clone() })
            }
            _ => None,
        }
    }

    pub fn to_json(&self) -> Value {
        let slice_json =
            |slice: &Slice| if slice.size() != 0 { slice.to_json() } else { Value::Undefined };
        let structure_json =
            |structure: bool| if structure { true.into() } else { Value::Undefined };
        // JSON.stringify leaves out what is undefined.
        let object = |entries: Vec<(&str, Value)>| {
            let entries = entries.into_iter().filter(|(_, value)| !value.is_undefined());
            let entries = entries.map(|(key, value)| (key.into(), value)).collect();
            Value::Object(Arc::new(Object::from_entries(entries)))
        };
        match self {
            Step::Replace(ReplaceStep { from, to, slice, structure }) => object(vec![
                ("stepType", "replace".into()),
                ("from", (*from).into()),
                ("to", (*to).into()),
                ("slice", slice_json(slice)),
                ("structure", structure_json(*structure)),
            ]),
            Step::ReplaceAround(step) => object(vec![
                ("stepType", "replaceAround".into()),
                ("from", step.from.into()),
                ("to", step.to.into()),
                ("gapFrom", step.gap_from.into()),
                ("gapTo", step.gap_to.into()),
                ("insert", step.insert.into()),
                ("slice", slice_json(&step.slice)),
                ("structure", structure_json(step.structure)),
            ]),
            Step::AddMark { from, to, mark } | Step::RemoveMark { from, to, mark } => {
                let add = matches!(self, Step::AddMark { .. });
                object(vec![
                    ("stepType", if add { "addMark" } else { "removeMark" }.into()),
                    ("mark", mark.to_json()),
                    ("from", (*from).into()),
                    ("to", (*to).into()),
                ])
            }
            Step::MarkSet(steps) => object(vec![
                ("stepType", "markSet".into()),
                ("steps", Value::array(steps.iter().map(Step::to_json).collect())),
            ]),
            Step::AddNodeMark { pos, mark } | Step::RemoveNodeMark { pos, mark } => {
                let add = matches!(self, Step::AddNodeMark { .. });
                object(vec![
                    ("stepType", if add { "addNodeMark" } else { "removeNodeMark" }.into()),
                    ("pos", (*pos).into()),
                    ("mark", mark.to_json()),
                ])
            }
            Step::Attr { pos, attr, value } => object(vec![
                ("stepType", "attr".into()),
                ("pos", (*pos).into()),
                ("attr", attr.clone().into()),
                ("value", value.clone()),
            ]),
            Step::DocAttr { attr, value } => object(vec![
                ("stepType", "docAttr".into()),
                ("attr", attr.clone().into()),
                ("value", value.clone()),
            ]),
        }
    }

    pub fn from_json(schema: Schema, json: &Value) -> Result<Step> {
        let kind = json.get("stepType");
        if !kind.truthy() {
            return Err(Error::range("Invalid input for Step.fromJSON"));
        }
        let kind = kind.to_js_string().to_string_lossy();
        let int = |name: &str| number(json, name, "Step");
        let mark = || Mark::from_json(schema, json.get("mark"));
        let attr = || {
            let attr = json.get("attr").as_str().cloned();
            attr.ok_or_else(|| Error::range("Invalid input for AttrStep.fromJSON"))
        };
        Ok(match kind.as_str() {
            "replace" => Step::Replace(ReplaceStep {
                from: int("from")?,
                to: int("to")?,
                slice: Slice::from_json(schema, json.get("slice"))?,
                structure: json.get("structure").truthy(),
            }),
            "replaceAround" => Step::ReplaceAround(ReplaceAroundStep {
                from: int("from")?,
                to: int("to")?,
                gap_from: int("gapFrom")?,
                gap_to: int("gapTo")?,
                insert: int("insert")?,
                slice: Slice::from_json(schema, json.get("slice"))?,
                structure: json.get("structure").truthy(),
            }),
            "addMark" => Step::AddMark { from: int("from")?, to: int("to")?, mark: mark()? },
            "removeMark" => Step::RemoveMark { from: int("from")?, to: int("to")?, mark: mark()? },
            "markSet" => {
                let invalid = || Error::range("Invalid JSON for MarkSetStep");
                let steps = json.get("steps").as_array().ok_or_else(invalid)?;
                let known = |step: &Value| {
                    let kind = step.get("stepType").as_str();
                    kind.is_some_and(|kind| kind.is("addMark") || kind.is("removeMark"))
                };
                if !steps.iter().all(known) {
                    return Err(invalid());
                }
                let steps = steps.iter().map(|step| Step::from_json(schema, step));
                Step::MarkSet(steps.collect::<Result<_>>()?)
            }
            "addNodeMark" => Step::AddNodeMark { pos: int("pos")?, mark: mark()? },
            "removeNodeMark" => Step::RemoveNodeMark { pos: int("pos")?, mark: mark()? },
            "attr" => {
                Step::Attr { pos: int("pos")?, attr: attr()?, value: json.get("value").clone() }
            }
            "docAttr" => Step::DocAttr { attr: attr()?, value: json.get("value").clone() },
            _ => return Err(Error::range(format!("No step type {kind} defined"))),
        })
    }

    /// A step that adds or removes one mark on the node at `pos`.
    pub(crate) fn node_mark(add: bool, pos: i64, mark: &Mark) -> Step {
        let mark = mark.clone();
        if add { Step::AddNodeMark { pos, mark } } else { Step::RemoveNodeMark { pos, mark } }
    }
}

impl fmt::Debug for Step {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_json().to_json())
    }
}
