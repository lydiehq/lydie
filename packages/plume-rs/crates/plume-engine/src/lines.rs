use plume_model::{Fragment, LeafText, Node, Result, Value};

use crate::names::{Names, NodeRole};
use crate::util::join;

/// The text of `blocks` on one line of inline content, a line break between blocks: for a place that
/// holds a single paragraph, such as a cell of a Markdown table.
pub fn as_one_line(names: &Names, blocks: &Fragment) -> Result<Fragment> {
    fn add(node: &Node, lines: &mut Vec<Fragment>) {
        if node.is_textblock() {
            if node.content().size() > 0 {
                lines.push(node.content().clone());
            }
        } else if node.is_inline() {
            lines.push(node.clone().into());
        } else {
            node.children().for_each(|child| add(child, lines));
        }
    }
    let mut lines = Vec::new();
    blocks.children().for_each(|block| add(block, &mut lines));
    let mut line = Fragment::empty();
    for next in lines {
        if line.size() > 0 {
            let between = match names.node(NodeRole::LineBreak) {
                Some(line_break) => line_break.create(&Value::Null, None, None)?,
                None => names.schema.text(" ", None)?,
            };
            line = line.append(&between.into());
        }
        line = line.append(&next);
    }
    Ok(line)
}

/// Plain text for the pasteboard: a line per textblock, and for tables what spreadsheets take, a line
/// per row with tabs between its cells.
pub fn plain_text(names: &Names, content: &Fragment, object: &[u16]) -> Result<Vec<u16>> {
    let text = |node: &Node, between: &str| {
        let between: Vec<u16> = between.encode_utf16().collect();
        node.text_between(0, node.content().size(), Some(&between), LeafText::Text(object))
    };
    fn add(
        names: &Names,
        node: &Node,
        object: &[u16],
        text: &dyn Fn(&Node, &str) -> Result<Vec<u16>>,
        lines: &mut Vec<Vec<u16>>,
    ) -> Result<()> {
        if names.is_row(node) {
            let mut cells = Vec::new();
            for cell in node.children() {
                let mut cell = text(cell, " ")?;
                for unit in cell.iter_mut().filter(|unit| matches!(**unit, 9 | 10)) {
                    *unit = 32;
                }
                cells.push(cell);
            }
            lines.push(join(cells.iter().map(Vec::as_slice), &[9]));
        } else if node.is_textblock() {
            lines.push(text(node, "\n")?);
        } else if node.is_leaf() {
            lines.push(object.to_vec());
        } else {
            for child in node.children() {
                add(names, child, object, text, lines)?;
            }
        }
        Ok(())
    }
    let mut lines = Vec::new();
    let mut inline: Vec<u16> = Vec::new();
    for node in content.children() {
        if node.is_inline() {
            inline.extend_from_slice(node.text().map_or(object, |text| text));
        } else {
            add(names, node, object, &text, &mut lines)?;
        }
    }
    if !inline.is_empty() {
        lines.push(inline);
    }
    Ok(join(lines.iter().map(Vec::as_slice), &[10]))
}
