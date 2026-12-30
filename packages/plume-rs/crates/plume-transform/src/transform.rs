use plume_model::{
    ContentMatch, Error, ErrorKind, Fragment, Mark, MarkType, Node, NodeRange, NodeType, Result,
    Slice, Str, Value,
};

use crate::map::{Mappable, Mapping};
use crate::step::{Step, StepResult};
use crate::structure::Wrapper;
use crate::{mark, replace, structure};

/// The marks `remove_mark` and `remove_node_mark` take away.
#[derive(Clone, Copy)]
pub enum MarkSelector<'a> {
    Mark(&'a Mark),
    Type(MarkType),
    All,
}

/// The attributes `set_block_type` gives: the same for every block, or from the old block.
#[derive(Clone, Copy)]
pub enum BlockAttrs<'a> {
    Same(&'a Value),
    From(&'a dyn Fn(&Node) -> Value),
}

/// A document being changed step by step.
pub struct Transform {
    pub doc: Node,
    pub steps: Vec<Step>,
    /// The document before each of the steps.
    pub docs: Vec<Node>,
    pub mapping: Mapping,
}

impl Transform {
    pub fn new(doc: Node) -> Transform {
        Transform { doc, steps: Vec::new(), docs: Vec::new(), mapping: Mapping::default() }
    }

    pub fn before(&self) -> &Node {
        self.docs.first().unwrap_or(&self.doc)
    }

    /// Apply a step; one that fails is an error.
    pub fn step(&mut self, step: impl Into<Step>) -> Result<()> {
        match self.maybe_step(step)? {
            StepResult::Ok(_) => Ok(()),
            StepResult::Failed(message) => Err(Error::new(ErrorKind::Transform, message)),
        }
    }

    pub fn maybe_step(&mut self, step: impl Into<Step>) -> Result<StepResult> {
        let step = step.into();
        let result = step.apply(&self.doc)?;
        if let StepResult::Ok(doc) = &result {
            self.mapping.append_map(step.get_map(), None);
            self.docs.push(std::mem::replace(&mut self.doc, doc.clone()));
            self.steps.push(step);
        }
        Ok(result)
    }

    pub fn doc_changed(&self) -> bool {
        !self.steps.is_empty()
    }

    /// The range, in the new document, that covers all replaced content.
    pub fn changed_range(&self) -> Option<(i64, i64)> {
        const FAR: i64 = 1_000_000_000;
        let (mut from, mut to) = (FAR, -FAR);
        for (i, map) in self.mapping.maps().iter().enumerate() {
            if i > 0 {
                from = map.map(from, 1);
                to = map.map(to, -1);
            }
            map.for_each(|_, _, new_start, new_end| {
                from = from.min(new_start);
                to = to.max(new_end);
            });
        }
        (from != FAR).then_some((from, to))
    }

    pub fn replace(&mut self, from: i64, to: i64, slice: &Slice) -> Result<()> {
        match replace::replace_step(&self.doc, from, to, slice)? {
            Some(step) => self.step(step),
            None => Ok(()),
        }
    }

    pub fn replace_with(&mut self, from: i64, to: i64, content: impl Into<Fragment>) -> Result<()> {
        self.replace(from, to, &Slice::new(content.into(), 0, 0))
    }

    pub fn delete(&mut self, from: i64, to: i64) -> Result<()> {
        self.replace(from, to, &Slice::empty())
    }

    pub fn insert(&mut self, pos: i64, content: impl Into<Fragment>) -> Result<()> {
        self.replace_with(pos, pos, content)
    }

    pub fn replace_range(&mut self, from: i64, to: i64, slice: &Slice) -> Result<()> {
        replace::replace_range(self, from, to, slice)
    }

    pub fn replace_range_with(&mut self, from: i64, to: i64, node: Node) -> Result<()> {
        replace::replace_range_with(self, from, to, node)
    }

    pub fn delete_range(&mut self, from: i64, to: i64) -> Result<()> {
        replace::delete_range(self, from, to)
    }

    pub fn lift(&mut self, range: &NodeRange, target: i64) -> Result<()> {
        structure::lift(self, range, target)
    }

    pub fn join(&mut self, pos: i64, depth: i64) -> Result<()> {
        structure::join(self, pos, depth)
    }

    pub fn wrap(&mut self, range: &NodeRange, wrappers: &[Wrapper]) -> Result<()> {
        structure::wrap(self, range, wrappers)
    }

    pub fn set_block_type(
        &mut self,
        from: i64,
        to: i64,
        node_type: NodeType,
        attrs: BlockAttrs,
    ) -> Result<()> {
        structure::set_block_type(self, from, to, node_type, attrs)
    }

    /// Without a type the node keeps its own, without marks its marks.
    pub fn set_node_markup(
        &mut self,
        pos: i64,
        node_type: Option<NodeType>,
        attrs: &Value,
        marks: Option<&[Mark]>,
    ) -> Result<()> {
        structure::set_node_markup(self, pos, node_type, attrs, marks)
    }

    pub fn set_node_attribute(
        &mut self,
        pos: i64,
        attr: impl Into<Str>,
        value: impl Into<Value>,
    ) -> Result<()> {
        self.step(Step::Attr { pos, attr: attr.into(), value: value.into() })
    }

    pub fn set_doc_attribute(
        &mut self,
        attr: impl Into<Str>,
        value: impl Into<Value>,
    ) -> Result<()> {
        self.step(Step::DocAttr { attr: attr.into(), value: value.into() })
    }

    pub fn add_node_mark(&mut self, pos: i64, mark: &Mark) -> Result<()> {
        self.step(Step::node_mark(true, pos, mark))
    }

    pub fn remove_node_mark(&mut self, pos: i64, selector: MarkSelector) -> Result<()> {
        let node = self.doc.node_at(pos)?;
        let node = node.ok_or_else(|| Error::range(format!("No node at position {pos}")))?;
        let selected = |mark: &&Mark| match selector {
            MarkSelector::Mark(wanted) => *mark == wanted,
            MarkSelector::Type(mark_type) => mark.mark_type() == mark_type,
            MarkSelector::All => true,
        };
        let marks: Vec<&Mark> = node.marks().iter().filter(selected).collect();
        // Several are removed from the last one on; a single mark is removed once.
        let once = matches!(selector, MarkSelector::Mark(_));
        let count = if once { marks.len().min(1) } else { marks.len() };
        marks[..count]
            .iter()
            .rev()
            .try_for_each(|mark| self.step(Step::node_mark(false, pos, mark)))
    }

    pub fn split(
        &mut self,
        pos: i64,
        depth: i64,
        types_after: Option<&[Option<Wrapper>]>,
    ) -> Result<()> {
        structure::split(self, pos, depth, types_after)
    }

    pub fn add_mark(&mut self, from: i64, to: i64, mark: &Mark) -> Result<()> {
        mark::add_mark(self, from, to, mark)
    }

    pub fn remove_mark(&mut self, from: i64, to: i64, selector: MarkSelector) -> Result<()> {
        mark::remove_mark(self, from, to, selector)
    }

    pub fn clear_incompatible(
        &mut self,
        pos: i64,
        parent_type: NodeType,
        start: Option<ContentMatch>,
    ) -> Result<()> {
        mark::clear_incompatible(self, pos, parent_type, start, true)
    }
}
