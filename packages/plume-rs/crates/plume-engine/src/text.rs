use plume_model::{Node, Result};

use crate::definition::values::text_of;
use crate::definition::{BlockDef, BlockKind, Preset, View};
use crate::util::OBJECT;

/// A stretch of the text: each unit a position of the document, or all of it one object.
struct Stretch {
    at: usize,
    from: i64,
    /// Where an object ends.
    to: Option<i64>,
}

/// Text as a reader sees it, with where each unit starts and ends in the document. An inline object
/// counts as what its pill says, as a whole; one that says nothing separates words, or is left out
/// with `objects` false.
pub struct ReadText<'a> {
    pub text: Vec<u16>,
    stretches: Vec<Stretch>,
    preset: &'a Preset,
    objects: bool,
}

impl ReadText<'_> {
    pub fn new(preset: &Preset, objects: bool) -> ReadText<'_> {
        ReadText { text: Vec::new(), stretches: Vec::new(), preset, objects }
    }

    pub fn clear(&mut self) {
        self.text.clear();
        self.stretches.clear();
    }

    pub fn block(&mut self, block: &Node, block_pos: i64) -> Result<()> {
        let mut pos = block_pos + 1;
        for child in block.children() {
            let end = pos + child.node_size();
            match child.text() {
                Some(text) => {
                    self.stretches.push(Stretch { at: self.text.len(), from: pos, to: None });
                    self.text.extend_from_slice(text);
                }
                None => {
                    let said = self.said(child)?;
                    self.add(&said, pos, end);
                }
            }
            pos = end;
        }
        Ok(())
    }

    pub fn add(&mut self, value: &[u16], from: i64, to: i64) {
        if !value.is_empty() {
            self.stretches.push(Stretch { at: self.text.len(), from, to: Some(to) });
            self.text.extend_from_slice(value);
        }
    }

    fn said(&self, node: &Node) -> Result<Vec<u16>> {
        if let Some(BlockDef {
            kind: BlockKind::Atom { view: View::Pill { text, .. }, .. }, ..
        }) = self.preset.block(node.node_type())
        {
            return Ok(text_of(text, node)?.to_vec());
        }
        let text = node.text_content()?;
        Ok(if text.is_empty() && self.objects { vec![OBJECT] } else { text })
    }

    fn stretch(&self, at: usize) -> &Stretch {
        &self.stretches[self.stretches.partition_point(|stretch| stretch.at <= at) - 1]
    }

    pub fn start(&self, at: usize) -> i64 {
        let stretch = self.stretch(at);
        if stretch.to.is_some() { stretch.from } else { stretch.from + (at - stretch.at) as i64 }
    }

    pub fn end(&self, at: usize) -> i64 {
        let stretch = self.stretch(at);
        stretch.to.unwrap_or(stretch.from + (at - stretch.at) as i64 + 1)
    }
}
