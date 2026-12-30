//! HTML for other apps to paste: the same tags `read_html` reads, other blocks as what they hold.

use plume_model::{Fragment, Mark, Node, Result, Str, Value, number_to_string};

use super::own::{Tag, write_own};
use super::{depth_of, with_room};
use crate::names::{MarkRole, Names, NodeRole};
use crate::util::{attr_named, nullish, to_number, units};

fn escape(text: &[u16]) -> Vec<u16> {
    let mut out = Vec::with_capacity(text.len());
    for unit in text {
        match u8::try_from(*unit) {
            Ok(b'&') => out.extend(units("&amp;")),
            Ok(b'<') => out.extend(units("&lt;")),
            Ok(b'>') => out.extend(units("&gt;")),
            _ => out.push(*unit),
        }
    }
    out
}

struct Writer<'a> {
    names: &'a Names,
    out: Vec<u16>,
}

fn number(node: &Node, name: &str, or: f64) -> f64 {
    let value = attr_named(node.attrs(), name);
    if nullish(value) { or } else { to_number(value) }
}

impl Writer<'_> {
    fn put(&mut self, html: &str) {
        self.out.extend(html.encode_utf16());
    }

    fn escaped(&mut self, text: &[u16]) {
        self.out.extend(escape(text));
    }

    fn attr(&mut self, name: &str, value: &[u16]) {
        self.put(" ");
        self.put(name);
        self.put("=\"");
        for unit in escape(value) {
            if unit == u16::from(b'"') { self.put("&quot;") } else { self.out.push(unit) }
        }
        self.put("\"");
    }

    fn tag_of(&self, mark: &Mark) -> &'static str {
        let is = |role: MarkRole| self.names.mark(role) == Some(mark.mark_type());
        let known = [
            (MarkRole::Link, "a"),
            (MarkRole::Bold, "strong"),
            (MarkRole::Italic, "em"),
            (MarkRole::Strike, "s"),
            (MarkRole::Code, "code"),
            (MarkRole::Highlight, "mark"),
            (MarkRole::Underline, "u"),
        ];
        known.into_iter().find(|(role, _)| is(*role)).map_or("span", |(_, tag)| tag)
    }

    fn close(&mut self, marks: &[Mark]) {
        for mark in marks.iter().rev() {
            let tag = self.tag_of(mark);
            self.put(&format!("</{tag}>"));
        }
    }

    fn inline(&mut self, content: &Fragment) -> Result<()> {
        let mut active: Vec<Mark> = Vec::new();
        for node in content.children() {
            let same = active.iter().zip(node.marks().iter()).take_while(|(a, b)| a == b).count();
            self.close(&active[same..]);
            for mark in &node.marks()[same..] {
                let tag = self.tag_of(mark);
                self.put(&format!("<{tag}"));
                if tag == "a" {
                    let href = attr_named(mark.attrs(), "href");
                    let href = if nullish(href) { "".into() } else { href.to_js_string() };
                    self.attr("href", &href);
                }
                self.put(">");
            }
            active = node.marks().to_vec();
            self.leaf(node)?;
        }
        self.close(&active);
        Ok(())
    }

    fn image(&mut self, node: &Node) {
        let held = |name: &str| attr_named(node.attrs(), name);
        let src = held("src");
        let src = if nullish(src) { "".into() } else { src.to_js_string() };
        self.put("<img");
        self.attr("src", &src);
        for name in ["alt", "title"] {
            if held(name).truthy() {
                self.attr(name, &held(name).to_js_string());
            }
        }
        self.put(">");
    }

    fn wrapped(&mut self, tag: &Tag, content: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        self.put("<");
        self.out.extend_from_slice(&tag.tag);
        for (name, value) in &tag.attrs {
            self.attr(&format!("data-{}", name.to_string_lossy()), value);
        }
        self.put(">");
        self.out.extend_from_slice(&tag.before);
        if let Some(inside) = &tag.inside {
            self.put("<div");
            if !inside.is_empty() {
                self.attr(&inside.to_string_lossy(), &[]);
            }
            self.put(">");
        }
        content(self)?;
        if tag.inside.is_some() {
            self.put("</div>");
        }
        self.put("</");
        self.out.extend_from_slice(&tag.tag);
        self.put(">");
        Ok(())
    }

    fn leaf(&mut self, node: &Node) -> Result<()> {
        if let Some(text) = node.text() {
            self.escaped(text);
        } else if self.names.is(node, NodeRole::LineBreak) {
            self.put("<br>");
        } else if self.names.is(node, NodeRole::Image) {
            self.image(node);
        } else if let Some(own) = write_own(node, self.names, escape)? {
            self.wrapped(&own, |to| {
                to.escaped(&own.text);
                Ok(())
            })?;
        } else {
            let text: Str = match node.node_type().leaf_text() {
                Some(text) => text(node).into(),
                None => node.text_content()?.into(),
            };
            self.escaped(&text);
        }
        Ok(())
    }

    fn children(&mut self, node: &Node) -> Result<()> {
        node.children().try_for_each(|child| self.block(child))
    }

    fn within(&mut self, node: &Node, open: &str, close: &str) -> Result<()> {
        self.put(open);
        self.children(node)?;
        self.put(close);
        Ok(())
    }

    fn cell(&mut self, node: &Node, tag: &str) -> Result<()> {
        self.put(&format!("<{tag}"));
        for name in ["colspan", "rowspan"] {
            let span = number(node, name, 1.0);
            if span > 1.0 {
                self.put(&format!(" {name}=\"{}\"", number_to_string(span)));
            }
        }
        let widths = attr_named(node.attrs(), "colwidth");
        if widths.as_array().is_some_and(|widths| !widths.is_empty()) {
            self.attr("colwidth", &widths.to_js_string());
        }
        let align = attr_named(node.attrs(), "align");
        if align.truthy() {
            let align = [&units("text-align: ")[..], &align.to_js_string()].concat();
            self.attr("style", &align);
        }
        self.within(node, ">", &format!("</{tag}>"))
    }

    fn block(&mut self, node: &Node) -> Result<()> {
        if node.is_inline() {
            return self.inline(&node.clone().into());
        }
        let names = self.names;
        let line = |to: &mut Self, tag: &str| {
            to.put(&format!("<{tag}>"));
            to.inline(node.content())?;
            to.put(&format!("</{tag}>"));
            Ok(())
        };
        match names.role_of(node.node_type()) {
            Some(NodeRole::Paragraph) => return line(self, "p"),
            Some(NodeRole::Heading) => {
                let level = number_to_string(number(node, "level", 1.0));
                return line(self, &format!("h{level}"));
            }
            Some(NodeRole::BulletList) => return self.within(node, "<ul>", "</ul>"),
            Some(NodeRole::OrderedList) => {
                let start = number(node, "start", 1.0);
                let start = match start == 1.0 {
                    true => String::new(),
                    false => format!(" start=\"{}\"", number_to_string(start)),
                };
                return self.within(node, &format!("<ol{start}>"), "</ol>");
            }
            Some(NodeRole::ListItem) => return self.within(node, "<li>", "</li>"),
            // GitHub's task list, with what TipTap knows one by.
            Some(NodeRole::TaskList) => {
                let open = "<ul class=\"contains-task-list\" data-type=\"taskList\">";
                return self.within(node, open, "</ul>");
            }
            Some(NodeRole::TaskItem) => {
                let checked = attr_named(node.attrs(), "checked");
                let on = matches!(checked, Value::Bool(true));
                let box_on = if checked.truthy() { " checked" } else { "" };
                let open = format!(
                    "<li class=\"task-list-item\" data-type=\"taskItem\" data-checked=\"{on}\">\
                     <input type=\"checkbox\" disabled{box_on}>"
                );
                return self.within(node, &open, "</li>");
            }
            Some(NodeRole::Quote) => return self.within(node, "<blockquote>", "</blockquote>"),
            Some(NodeRole::CodeBlock) => {
                let language = attr_named(node.attrs(), "language");
                self.put("<pre><code");
                if language.truthy() {
                    let class = [&units("language-")[..], &language.to_js_string()].concat();
                    self.attr("class", &class);
                }
                self.put(">");
                self.escaped(&node.text_content()?);
                self.put("</code></pre>");
                return Ok(());
            }
            Some(NodeRole::Rule) => {
                self.put("<hr>");
                return Ok(());
            }
            Some(NodeRole::Image) => {
                self.image(node);
                return Ok(());
            }
            Some(NodeRole::Table) => {
                return self.within(node, "<table><tbody>", "</tbody></table>");
            }
            Some(NodeRole::TableRow) => return self.within(node, "<tr>", "</tr>"),
            Some(NodeRole::TableHeader) => return self.cell(node, "th"),
            Some(NodeRole::TableCell) => return self.cell(node, "td"),
            _ => {}
        }
        if let Some(own) = write_own(node, names, escape)? {
            return self.wrapped(&own, |to| {
                if node.is_textblock() || node.is_leaf() {
                    to.escaped(&own.text);
                    return Ok(());
                }
                to.children(node)
            });
        }
        if node.is_textblock() {
            return line(self, "p");
        }
        if node.is_leaf() {
            self.put("<p>");
            self.leaf(node)?;
            self.put("</p>");
            return Ok(());
        }
        self.within(node, "<div>", "</div>")
    }
}

pub fn write_html(content: &Fragment, names: &Names) -> Result<Vec<u16>> {
    let depth = content.children().map(depth_of).max().unwrap_or(0);
    with_room(depth, || {
        let mut writer = Writer { names, out: Vec::new() };
        content.children().try_for_each(|node| writer.block(node))?;
        Ok(writer.out)
    })
}
