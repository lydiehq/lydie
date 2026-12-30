//! What other apps put on the pasteboard as HTML, as content of the schema, by the roles of its nodes
//! and marks and the elements a definition gives the others.

use std::borrow::Cow;
use std::sync::Arc;

use plume_model::{
    Error, Fragment, Mark, Marks, Node, NodeType, Object, Result, Slice, Str, Value,
};

use super::lists::{is_blank, number, whole, with_lists};
use super::own::{Own, read_own};
use super::parse::{Element, HtmlNode, ascii, parse_html_tree};
use super::{depth_of, with_room};
use crate::lines::as_one_line;
use crate::names::{MarkRole, Names, NodeRole};
use crate::util::{lower, missing, trim, units};

const BLOCK: [&str; 41] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "center",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "html",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
];
const LISTS: [&str; 2] = ["ul", "ol"];

const LINE_FEED: u16 = b'\n' as u16;
const SPACE: u16 = b' ' as u16;

fn has_block(node: &HtmlNode) -> bool {
    node.element().is_some_and(|own| own.is(&BLOCK) || own.children.iter().any(has_block))
}

fn is_space(unit: u16) -> bool {
    trim(&[unit]).is_empty()
}

fn words(text: &[u16]) -> impl Iterator<Item = &[u16]> {
    text.split(|unit| is_space(*unit)).filter(|word| !word.is_empty())
}

/// "[ ] " or "[x] " at the start of an item: whether it is ticked, and what is after it. How Notion
/// copies a to-do.
fn to_do(text: &[u16]) -> Option<(bool, &[u16])> {
    let bracket = text.iter().position(|unit| !is_space(*unit))?;
    let rest = text[bracket..].strip_prefix(&[u16::from(b'[')])?;
    let mark = ascii(*rest.first()?);
    let rest = if matches!(mark, ' ' | 'x' | 'X') { &rest[1..] } else { rest };
    let rest = rest.strip_prefix(&[u16::from(b']')])?;
    let spaces = rest.iter().take_while(|unit| is_space(**unit)).count();
    (spaces > 0).then(|| (matches!(mark, 'x' | 'X'), &rest[spaces..]))
}

fn has_scheme(href: &[u16], schemes: &[&str]) -> bool {
    let start = href.iter().position(|unit| !is_space(*unit)).unwrap_or(href.len());
    let href = &href[start..];
    schemes.iter().any(|scheme| {
        let own = href.iter().map(|unit| ascii(*unit).to_ascii_lowercase());
        own.take(scheme.len() + 1).eq(scheme.chars().chain([':']))
    })
}

fn is_safe(href: &[u16]) -> bool {
    !has_scheme(href, &["javascript", "vbscript", "data"])
}

/// Pictures the pasteboard names but no one else can load.
fn is_unreachable(src: &[u16]) -> bool {
    has_scheme(src, &["data", "file", "blob", "cid", "webkit-fake-url", "about"])
}

fn has_class(element: &Element, name: &str) -> bool {
    let held = element.attr("class");
    held.is_some_and(|held| words(held).any(|own| own.iter().map(|u| ascii(*u)).eq(name.chars())))
}

struct Css(Vec<(Vec<u16>, Vec<u16>)>);

impl Css {
    fn of(element: &Element) -> Css {
        let mut found: Vec<(Vec<u16>, Vec<u16>)> = Vec::new();
        let style = element.attr("style").map_or(&[][..], |style| style);
        for part in style.split(|unit| *unit == u16::from(b';')) {
            let colon = part.iter().position(|unit| *unit == u16::from(b':'));
            let Some(colon) = colon.filter(|colon| *colon > 0) else { continue };
            let (name, value) = (lower(trim(&part[..colon])), lower(trim(&part[colon + 1..])));
            match found.iter_mut().find(|(own, _)| *own == name) {
                Some(own) => own.1 = value,
                None => found.push((name, value)),
            }
        }
        Css(found)
    }

    fn get(&self, name: &str) -> Option<Str> {
        let is = |own: &[u16]| own.iter().map(|unit| ascii(*unit)).eq(name.chars());
        self.0.iter().find(|(own, _)| is(own)).map(|(_, value)| value[..].into())
    }

    fn is(&self, name: &str, values: &[&str]) -> bool {
        self.get(name).is_some_and(|own| values.iter().any(|value| own.is(value)))
    }

    fn says(&self, names: &[&str], word: &str) -> bool {
        let word = units(word);
        names
            .iter()
            .filter_map(|name| self.get(name))
            .any(|own| own.windows(word.len()).any(|part| part == word))
    }
}

fn text_of(nodes: &[HtmlNode], out: &mut Vec<u16>) {
    for node in nodes {
        match node {
            HtmlNode::Text(text) => out.extend_from_slice(text),
            HtmlNode::Element(element) if element.tag == "br" => out.push(LINE_FEED),
            HtmlNode::Element(element) => text_of(&element.children, out),
        }
    }
}

fn is_silent(element: &Element) -> bool {
    let mut text = Vec::new();
    if element.tag == "br" {
        return true;
    }
    text_of(&element.children, &mut text);
    trim(&text).is_empty()
}

/// `spaces`: the source keeps runs of spaces, though not line breaks.
#[derive(Clone)]
struct Context {
    marks: Marks,
    pre: bool,
    spaces: bool,
}

enum Piece {
    Line(Vec<Node>),
    Block(Node),
}

/// Builds the inline content of one textblock, collapsing white space as a browser lays it out.
struct Line<'a> {
    names: &'a Names,
    nodes: Vec<Node>,
    /// What ended before the line's current run: runs of inline content and the blocks between.
    before: Vec<Piece>,
    space: bool,
}

impl<'a> Line<'a> {
    fn new(names: &'a Names) -> Line<'a> {
        Line { names, nodes: Vec::new(), before: Vec::new(), space: true }
    }

    fn text(&mut self, value: &[u16], marks: &Marks, pre: bool, spaces: bool) -> Result<()> {
        let mut text: Vec<u16> = Vec::with_capacity(value.len());
        for (i, unit) in value.iter().enumerate() {
            let char = ascii(*unit);
            if pre {
                text.push(*unit);
            } else if spaces {
                let of_pair = char == '\n' && i > 0 && ascii(value[i - 1]) == '\r';
                if !of_pair {
                    text.push(if matches!(char, '\r' | '\n') { SPACE } else { *unit });
                }
            } else if !matches!(char, ' ' | '\t' | '\n' | '\r' | '\x0c') {
                text.push(*unit);
            } else if text.last() != Some(&SPACE) || text.is_empty() {
                text.push(SPACE);
            }
        }
        if !pre && !spaces && self.space && text.first() == Some(&SPACE) {
            text.remove(0);
        }
        if text.is_empty() {
            return Ok(());
        }
        self.space = !pre && text.last() == Some(&SPACE);
        self.nodes.push(self.names.schema.text(text, Some(marks))?);
        Ok(())
    }

    fn atom(&mut self, node: Node, breaks: bool) {
        self.nodes.push(node);
        self.space = breaks;
    }

    /// A block in the middle of a line (an image, where images are blocks): the line goes on after it
    /// as another of the same kind.
    fn block(&mut self, node: Node) -> Result<()> {
        self.end(false)?;
        self.before.push(Piece::Block(node));
        self.space = true;
        Ok(())
    }

    /// The line in order: inline content for a textblock each, and blocks as they are. `open`: the
    /// line ends the slice, which goes on into the line it is pasted into.
    fn pieces(&mut self, open: bool) -> Result<Vec<Piece>> {
        self.end(open)?;
        Ok(std::mem::take(&mut self.before))
    }

    /// A line of nothing but spaces and breaks is no line.
    fn end(&mut self, open: bool) -> Result<()> {
        let is_break = |node: &Node| self.names.is(node, NodeRole::LineBreak);
        let mut nodes = std::mem::take(&mut self.nodes);
        if nodes.iter().all(|n| n.text().is_some_and(|t| trim(t).is_empty()) || is_break(n)) {
            return Ok(());
        }
        while nodes.last().is_some_and(is_break) {
            nodes.pop();
        }
        let last = nodes.last().and_then(|last| Some((last.text()?, last.marks())));
        if let Some((text, marks)) = last.filter(|(text, _)| !open && text.last() == Some(&SPACE)) {
            let end = text.iter().rposition(|unit| *unit != SPACE).map_or(0, |at| at + 1);
            let kept = match end {
                0 => None,
                end => Some(self.names.schema.text(&text[..end], Some(marks))?),
            };
            nodes.pop();
            nodes.extend(kept);
        }
        if !nodes.is_empty() {
            self.before.push(Piece::Line(nodes));
        }
        Ok(())
    }
}

/// Content a node type takes, made to fit: blocks it does not take are replaced by what they hold, a
/// textblock by a paragraph. None when nothing fits.
fn fit(names: &Names, of: NodeType, attrs: &Value, blocks: &[Node]) -> Result<Option<Node>> {
    let content: Fragment = blocks.to_vec().into();
    if of.valid_content(&content) {
        return of.create(attrs, Some(content), None).map(Some);
    }
    let flat = flatten(names, of, blocks)?;
    let made = of.create_and_fill(attrs, Some(flat.into()), None)?;
    let paragraph = of.content_match().default_type().filter(|line| line.is_textblock());
    let Some(paragraph) = paragraph.filter(|_| made.is_none()) else { return Ok(made) };
    // A cell of Markdown's holds one paragraph: several lines of text go on it with breaks.
    let line = as_one_line(names, &content)?;
    let line = match paragraph.valid_content(&line) {
        true => Some(paragraph.create(&Value::Null, Some(line), None)?.into()),
        false => None,
    };
    of.create_and_fill(attrs, line, None)
}

fn flatten(names: &Names, of: NodeType, blocks: &[Node]) -> Result<Vec<Node>> {
    let mut out: Vec<Node> = Vec::new();
    let paragraph = names.node(NodeRole::Paragraph);
    for block in blocks {
        let fits = of.content_match().match_type(block.node_type()).is_some() || {
            let with: Vec<Node> = out.iter().chain([block]).cloned().collect();
            of.valid_content(&with.into())
        };
        match paragraph {
            _ if fits => out.push(block.clone()),
            Some(paragraph) if block.is_textblock() && block.node_type() != paragraph => {
                out.push(paragraph.create(&Value::Null, Some(block.content().clone()), None)?);
            }
            _ if !block.is_leaf() && !block.is_textblock() => {
                let children: Vec<Node> = block.children().cloned().collect();
                out.extend(flatten(names, of, &children)?);
            }
            _ => out.push(block.clone()),
        }
    }
    Ok(out)
}

fn checkbox_of(element: &Element) -> Option<bool> {
    // Google Docs' checklists, and the web editor's own.
    let is = |name: &str, value: &str| element.attr(name).is_some_and(|own| own.is(value));
    let said = if is("role", "checkbox") {
        element.attr("aria-checked")
    } else if is("data-type", "taskItem") {
        element.attr("data-checked")
    } else {
        None
    };
    if let Some(said) = said {
        return Some(said.is("true"));
    }
    for child in &element.children {
        let child = match child {
            HtmlNode::Text(text) => {
                if let Some((ticked, _)) = to_do(text) {
                    return Some(ticked);
                }
                if !is_blank(child) {
                    return None;
                }
                continue;
            }
            HtmlNode::Element(child) => child,
        };
        let kind = child.attr("type").map(|kind| lower(kind));
        if child.tag == "input" && kind.is_some_and(|kind| kind == units("checkbox")) {
            return Some(child.attr("checked").is_some());
        }
        // Notion's export: <div class="checkbox checkbox-on">.
        if has_class(child, "checkbox") {
            return Some(has_class(child, "checkbox-on"));
        }
        if child.is(&BLOCK) && !child.is(&["p", "div"]) {
            return None;
        }
        if let Some(inner) = checkbox_of(child) {
            return Some(inner);
        }
        if !is_silent(child) {
            return None;
        }
    }
    None
}

fn without_checkbox(nodes: &[HtmlNode]) -> Vec<HtmlNode> {
    let mut started = false;
    let mut out = Vec::new();
    for node in nodes {
        let element = match node {
            HtmlNode::Text(text) => {
                let rest = to_do(text).filter(|_| !started).map(|(_, rest)| rest.into());
                started |= !is_blank(node);
                out.push(HtmlNode::Text(rest.unwrap_or_else(|| text.clone())));
                continue;
            }
            HtmlNode::Element(element) => element,
        };
        let picture = element.attr("aria-roledescription").is_some_and(|own| own.is("checkbox"));
        if element.tag == "input"
            || has_class(element, "checkbox")
            || (element.tag == "img" && picture)
        {
            continue;
        }
        if started || element.is(&LISTS) {
            out.push(node.clone());
            continue;
        }
        started = !is_silent(element);
        out.push(HtmlNode::Element(Arc::new(Element {
            tag: element.tag.clone(),
            attrs: element.attrs.clone(),
            children: without_checkbox(&element.children),
        })));
    }
    out
}

fn code_language(pre: &Element, parent: Option<&Element>) -> Option<Str> {
    let from = |element: &Element| {
        let classes = element.attr("class").map_or(&[][..], |classes| classes);
        let named = words(classes).find_map(|name| {
            let after = |prefix: &str| name.strip_prefix(&units(prefix)[..]);
            let own = ["language-", "lang-", "highlight-source-"].into_iter().find_map(after);
            own.filter(|own| !own.is_empty()).map(Str::from)
        });
        named.or_else(|| element.attr("data-language").or(element.attr("lang")).cloned())
    };
    let code = pre.children.iter().filter_map(HtmlNode::element).find(|child| child.tag == "code");
    code.and_then(|code| from(code)).or_else(|| from(pre)).or_else(|| parent.and_then(from))
}

struct Reader<'a> {
    names: &'a Names,
}

fn cells_of(row: &Element) -> impl Iterator<Item = &Arc<Element>> {
    row.children.iter().filter_map(HtmlNode::element).filter(|own| own.is(&["td", "th"]))
}

impl Reader<'_> {
    /// `nodes` as blocks: inline runs between blocks become paragraphs.
    fn blocks(
        &self,
        nodes: &[HtmlNode],
        context: &Context,
        parent: Option<&Element>,
        open: bool,
    ) -> Result<Vec<Node>> {
        let mut out = Vec::new();
        let mut line = Line::new(self.names);
        let flush = |line: &mut Line, open: bool, out: &mut Vec<Node>| -> Result<()> {
            let paragraph = self.names.node(NodeRole::Paragraph);
            for piece in line.pieces(open)? {
                match (piece, paragraph) {
                    (Piece::Block(block), _) => out.push(block),
                    (Piece::Line(nodes), Some(paragraph)) => {
                        out.push(paragraph.create(&Value::Null, Some(nodes.into()), None)?);
                    }
                    _ => {}
                }
            }
            line.space = true;
            Ok(())
        };
        for (i, node) in nodes.iter().enumerate() {
            let own = node.element().map(|element| read_own(element, self.names)).transpose()?;
            if let Some(own) = own.flatten().filter(|own| !own.node_type.is_inline()) {
                flush(&mut line, false, &mut out)?;
                out.extend(self.own(own, context)?);
                continue;
            }
            let Some(element) = node.element().filter(|_| has_block(node)) else {
                self.inline(node, context, &mut line)?;
                continue;
            };
            flush(&mut line, false, &mut out)?;
            let mut inner = self.inside(element, context)?;
            if element.is(&BLOCK) {
                inner.marks = context.marks.clone();
                out.extend(self.block(element, &inner, parent)?);
            } else {
                let end = open && i + 1 == nodes.len();
                out.extend(self.blocks(&element.children, &inner, Some(element), end)?);
            }
        }
        flush(&mut line, open, &mut out)?;
        Ok(out)
    }

    fn inside(&self, element: &Element, context: &Context) -> Result<Context> {
        let css = Css::of(element);
        let space = css.get("white-space").filter(|space| !space.is_empty());
        Ok(Context {
            marks: self.marks_for(element, &css, context)?,
            pre: context.pre,
            spaces: space.map_or(context.spaces, |space| space.starts_with(&units("pre"))),
        })
    }

    fn marks_for(&self, element: &Element, css: &Css, context: &Context) -> Result<Marks> {
        let mut marks = context.marks.clone();
        let mut add = |role: MarkRole, attrs: Value| -> Result<()> {
            if let Some(mark) = self.names.mark(role) {
                marks = mark.create(&attrs)?.add_to_set(&marks);
            }
            Ok(())
        };
        let weight = number(css.get("font-weight").as_ref());
        let heavy = css.is("font-weight", &["bold", "bolder"]) || weight >= 600.0;
        let light =
            css.is("font-weight", &["normal", "lighter"]) || (weight > 0.0 && weight < 600.0);
        let none = || Value::Undefined;
        match element.tag.as_str() {
            "b" | "strong" if !light => add(MarkRole::Bold, none())?,
            "i" | "em" if !css.is("font-style", &["normal"]) => add(MarkRole::Italic, none())?,
            "s" | "del" | "strike" => add(MarkRole::Strike, none())?,
            "code" | "kbd" | "samp" if !context.pre => add(MarkRole::Code, none())?,
            "mark" => add(MarkRole::Highlight, none())?,
            "u" | "ins" => add(MarkRole::Underline, none())?,
            "a" => {
                let href = element.attr("href");
                if let Some(href) = href.filter(|href| !href.is_empty() && is_safe(href)) {
                    add(MarkRole::Link, Value::object([("href", href.clone().into())]))?;
                }
            }
            _ => {}
        }
        // Google Docs puts every format in a span's style.
        if heavy {
            add(MarkRole::Bold, none())?;
        } else if light
            && element.tag == "span"
            && let Some(bold) = self.names.mark(MarkRole::Bold)
        {
            marks = bold.remove_from_set(&marks);
        }
        let mut add = |role: MarkRole| -> Result<()> {
            if let Some(mark) = self.names.mark(role) {
                marks = mark.create(&Value::Undefined)?.add_to_set(&marks);
            }
            Ok(())
        };
        if css.is("font-style", &["italic"]) {
            add(MarkRole::Italic)?;
        }
        let decoration = ["text-decoration", "text-decoration-line"];
        if css.says(&decoration, "line-through") {
            add(MarkRole::Strike)?;
        }
        if css.says(&decoration, "underline") && element.tag != "a" {
            add(MarkRole::Underline)?;
        }
        Ok(marks)
    }

    fn own(&self, own: Own, context: &Context) -> Result<Option<Node>> {
        let Own { node_type, attrs, content, text } = own;
        if node_type.is_leaf() {
            return node_type.create(&attrs, None, None).map(Some);
        }
        if node_type.is_textblock() || node_type.is_inline() {
            let text = match text.is_empty() {
                true => None,
                false => Some(self.names.schema.text(text, None)?.into()),
            };
            return node_type.create(&attrs, text, None).map(Some);
        }
        let plain = Context { marks: Marks::none(), ..context.clone() };
        let blocks = self.blocks(&content.children, &plain, Some(&content), false)?;
        fit(self.names, node_type, &attrs, &blocks)
    }

    fn inline(&self, node: &HtmlNode, context: &Context, line: &mut Line) -> Result<()> {
        let element = match node {
            HtmlNode::Text(text) => {
                return line.text(text, &context.marks, context.pre, context.spaces);
            }
            HtmlNode::Element(element) => element,
        };
        let own = read_own(element, self.names)?.filter(|own| own.node_type.is_inline());
        if let Some(own) = own {
            if let Some(made) = self.own(own, context)? {
                line.atom(made.mark(context.marks.clone()), false);
            }
            return Ok(());
        }
        match element.tag.as_str() {
            "br" => {
                return match self.names.node(NodeRole::LineBreak) {
                    Some(line_break) => {
                        line.atom(line_break.create(&Value::Null, None, None)?, true);
                        Ok(())
                    }
                    None => line.text(&[LINE_FEED], &context.marks, false, false),
                };
            }
            "img" => return self.picture(element, context, line),
            "input" => return Ok(()),
            _ => {}
        }
        // Safari's and Notes' way of keeping a plain space at an edge.
        if has_class(element, "Apple-converted-space") {
            return line.text(&[SPACE], &context.marks, false, true);
        }
        let inner = self.inside(element, context)?;
        element.children.iter().try_for_each(|child| self.inline(child, &inner, line))
    }

    fn picture(&self, element: &Element, context: &Context, line: &mut Line) -> Result<()> {
        if let Some(image) = self.image(element)? {
            if !image.is_inline() {
                return line.block(image);
            }
            let allows = |mark: &&Mark| image.node_type().allows_mark_type(mark.mark_type());
            let marks: Vec<Mark> = context.marks.iter().filter(allows).cloned().collect();
            line.atom(image.mark(marks.into()), false);
            return Ok(());
        }
        let alt = element.attr("alt").filter(|alt| !alt.is_empty());
        let unreachable = element.attr("src").is_some_and(|src| is_unreachable(src));
        match alt.filter(|_| !unreachable) {
            Some(alt) => line.text(alt, &context.marks, false, false),
            None => Ok(()),
        }
    }

    fn image(&self, element: &Element) -> Result<Option<Node>> {
        let src = element.attr("src").filter(|src| !src.is_empty());
        let (Some(image), Some(src)) = (self.names.node(NodeRole::Image), src) else {
            return Ok(None);
        };
        // An emoji drawn as a picture is its character (Slack, WordPress, X).
        if !is_safe(src)
            || is_unreachable(src)
            || element.attr("data-stringify-emoji").is_some()
            || has_class(element, "emoji")
        {
            return Ok(None);
        }
        let or_null = |name: &str| -> Value {
            element.attr(name).filter(|text| !text.is_empty()).cloned().into()
        };
        let attrs =
            [("src", src.clone().into()), ("alt", or_null("alt")), ("title", or_null("title"))];
        image.create(&Value::object(attrs), None, None).map(Some)
    }

    fn textblock(
        &self,
        role: NodeRole,
        attrs: &Value,
        element: &Element,
        context: &Context,
    ) -> Result<Vec<Node>> {
        let own = self.names.node(role);
        let Some(node_type) = own.or(self.names.node(NodeRole::Paragraph)) else {
            return Ok(Vec::new());
        };
        let mut line = Line::new(self.names);
        element.children.iter().try_for_each(|child| self.inline(child, context, &mut line))?;
        let attrs = if own.is_some() { attrs } else { &Value::Null };
        let pieces = line.pieces(false)?.into_iter().map(|piece| match piece {
            Piece::Block(block) => Ok(block),
            Piece::Line(nodes) => node_type.create(attrs, Some(nodes.into()), None),
        });
        pieces.collect()
    }

    fn block(
        &self,
        element: &Element,
        context: &Context,
        parent: Option<&Element>,
    ) -> Result<Vec<Node>> {
        let heading = |level: usize| {
            let attrs = Value::object([("level", level.into())]);
            self.textblock(NodeRole::Heading, &attrs, element, context)
        };
        match element.tag.as_str() {
            "h1" => heading(1),
            "h2" => heading(2),
            "h3" => heading(3),
            "h4" => heading(4),
            "h5" => heading(5),
            "h6" => heading(6),
            // Word's title style; its headings are headings.
            "p" if has_class(element, "MsoTitle") => heading(1),
            "p" | "dt" | "summary" | "figcaption" => {
                self.textblock(NodeRole::Paragraph, &Value::Null, element, context)
            }
            "hr" => {
                let rule = self.names.node(NodeRole::Rule);
                rule.iter().map(|rule| rule.create(&Value::Null, None, None)).collect()
            }
            "pre" => self.code(element, parent),
            "blockquote" => {
                let blocks = self.blocks(&element.children, context, Some(element), false)?;
                let quote = self.names.node(NodeRole::Quote).filter(|_| !blocks.is_empty());
                let made = quote.map(|quote| fit(self.names, quote, &Value::Null, &blocks));
                Ok(made.transpose()?.flatten().map_or(blocks, |made| vec![made]))
            }
            "ul" | "ol" => self.list(element, context),
            "table" => self.table(element, context),
            _ => self.blocks(&element.children, context, Some(element), false),
        }
    }

    fn code(&self, pre: &Element, parent: Option<&Element>) -> Result<Vec<Node>> {
        let mut text = Vec::new();
        text_of(&pre.children, &mut text);
        let text = text.strip_prefix(&[LINE_FEED]).unwrap_or(&text);
        let text = text.strip_suffix(&[LINE_FEED]).unwrap_or(text);
        let of = |text: &[u16]| self.names.schema.text(text, None).map(Fragment::from);
        if let Some(code) = self.names.node(NodeRole::CodeBlock) {
            let attrs = Value::object([("language", code_language(pre, parent).into())]);
            let text = if text.is_empty() { None } else { Some(of(text)?) };
            return Ok(vec![code.create(&attrs, text, None)?]);
        }
        let Some(paragraph) = self.names.node(NodeRole::Paragraph) else { return Ok(Vec::new()) };
        let lines = text.split(|unit| *unit == LINE_FEED).filter(|line| !trim(line).is_empty());
        lines.map(|line| paragraph.create(&Value::Null, Some(of(line)?), None)).collect()
    }

    fn list(&self, element: &Element, context: &Context) -> Result<Vec<Node>> {
        let mut items: Vec<(Option<bool>, Vec<Node>)> = Vec::new();
        // What is in a list and in no item: one item for all that follow one another.
        let mut stray = false;
        let add = |items: &mut Vec<(Option<bool>, Vec<Node>)>, stray: bool, blocks: Vec<Node>| {
            match items.last_mut().filter(|_| stray) {
                Some(last) => last.1.extend(blocks),
                None => items.push((None, blocks)),
            }
        };
        for child in &element.children {
            let alone = std::slice::from_ref(child);
            let HtmlNode::Element(own) = child else {
                if !is_blank(child) {
                    add(&mut items, stray, self.blocks(alone, context, None, false)?);
                    stray = true;
                }
                continue;
            };
            // Google Docs nests a list beside the item it belongs to.
            if let Some((_, blocks)) = items.last_mut().filter(|_| own.is(&LISTS)) {
                blocks.extend(self.list(own, context)?);
                continue;
            }
            if own.tag != "li" {
                add(&mut items, stray, self.blocks(alone, context, Some(element), false)?);
                stray = true;
                continue;
            }
            stray = false;
            let checked = checkbox_of(own);
            let children = match checked {
                None => Cow::Borrowed(&own.children),
                Some(_) => Cow::Owned(without_checkbox(&own.children)),
            };
            items.push((checked, self.blocks(&children, context, Some(own), false)?));
        }
        let tasks = items.iter().any(|(checked, _)| checked.is_some())
            || has_class(element, "contains-task-list")
            || has_class(element, "to-do-list");
        let ordered = element.tag == "ol" && !tasks;
        let (list, item) = match (tasks, ordered) {
            (true, _) => (NodeRole::TaskList, NodeRole::TaskItem),
            (_, true) => (NodeRole::OrderedList, NodeRole::ListItem),
            _ => (NodeRole::BulletList, NodeRole::ListItem),
        };
        let loose = |items: Vec<(Option<bool>, Vec<Node>)>| {
            items.into_iter().flat_map(|(_, blocks)| blocks).collect()
        };
        let (Some(list), Some(item)) = (self.names.node(list), self.names.node(item)) else {
            return Ok(loose(items));
        };
        let mut made = Vec::new();
        for (checked, blocks) in &items {
            let attrs = match tasks {
                true => Value::object([("checked", (*checked == Some(true)).into())]),
                false => Value::Null,
            };
            made.extend(fit(self.names, item, &attrs, blocks)?);
        }
        if made.is_empty() {
            return Ok(Vec::new());
        }
        let start = whole(number(element.attr("start"))).filter(|_| ordered);
        let attrs = start.map_or(Value::Null, |start| Value::object([("start", start.into())]));
        let list = fit(self.names, list, &attrs, &made)?;
        Ok(list.map_or_else(|| loose(items), |list| vec![list]))
    }

    fn table(&self, element: &Element, context: &Context) -> Result<Vec<Node>> {
        fn collect<'a>(node: &'a Element, rows: &mut Vec<&'a Arc<Element>>) {
            for child in node.children.iter().filter_map(HtmlNode::element) {
                if child.tag == "tr" {
                    rows.push(child);
                } else if child.is(&["thead", "tbody", "tfoot"]) {
                    collect(child, rows);
                }
            }
        }
        let mut rows = Vec::new();
        collect(element, &mut rows);
        let node = |role: NodeRole| self.names.node(role);
        let (table, row, cell) =
            (node(NodeRole::Table), node(NodeRole::TableRow), node(NodeRole::TableCell));
        let (Some(table), Some(row), Some(cell)) = (table, row, cell) else {
            let mut out = Vec::new();
            for own in rows.iter().flat_map(|row| cells_of(row)) {
                out.extend(self.blocks(&own.children, context, Some(own), false)?);
            }
            return Ok(out);
        };
        let mut made = Vec::new();
        for tr in rows {
            let mut cells = Vec::new();
            for own in cells_of(tr) {
                let header = node(NodeRole::TableHeader).filter(|_| own.tag == "th");
                let of = header.unwrap_or(cell);
                let attrs = cell_attrs(own, of)?;
                let inner = self.inside(own, context)?;
                let blocks = self.blocks(&own.children, &inner, Some(own), false)?;
                cells.extend(fit(self.names, of, &attrs, &blocks)?);
            }
            made.extend(fit(self.names, row, &Value::Null, &cells)?);
        }
        if made.is_empty() {
            return Ok(Vec::new());
        }
        Ok(fit(self.names, table, &Value::Null, &made)?.into_iter().collect())
    }
}

fn cell_attrs(cell: &Element, of: NodeType) -> Result<Value> {
    let known = of.spec().get("attrs").as_object().ok_or_else(|| missing("a cell's attributes"))?;
    let has = |name: &str| known.iter().any(|(own, _)| own.is(name));
    let mut attrs = Object::new();
    for name in ["colspan", "rowspan"] {
        let span = number(cell.attr(name));
        if has(name) && span > 1.0 {
            attrs.set(name.into(), span.into());
        }
    }
    let widths = cell.attr("colwidth").map_or(&[][..], |widths| widths);
    let widths = widths.split(|unit| *unit == u16::from(b','));
    let widths: Vec<f64> = widths.map(|width| number(Some(&width.into()))).collect();
    if has("colwidth") && widths.iter().all(|width| *width > 0.0) {
        let widths: Vec<Value> = widths.into_iter().map(Value::from).collect();
        attrs.set("colwidth".into(), widths.into());
    }
    let align = cell.attr("align").cloned().or_else(|| Css::of(cell).get("text-align"));
    let align = align.filter(|own| ["left", "center", "right"].iter().any(|side| own.is(side)));
    if let Some(align) = align.filter(|_| has("align")) {
        attrs.set("align".into(), align.into());
    }
    Ok(Value::Object(Arc::new(attrs)))
}

/// What a document may be nested, for everything that walks one on a phone's stack.
const MAX_NODES: usize = 400;

/// Open at both ends, as ProseMirror opens a parsed slice.
pub fn read_html(html: &[u16], names: &Names) -> Result<Slice> {
    let (tree, depth) = parse_html_tree(html)?;
    with_room(depth, || read_tree(tree, names))
}

fn read_tree(tree: Element, names: &Names) -> Result<Slice> {
    let tree = with_items_in_lists(with_lists(&tree).unwrap_or(tree));
    let context = Context { marks: Marks::none(), pre: false, spaces: false };
    let blocks = Reader { names }.blocks(&tree.children, &context, None, true)?;
    if blocks.is_empty() {
        return Ok(Slice::empty());
    }
    if blocks.iter().any(|block| depth_of(block) > MAX_NODES) {
        return Err(Error::range("HTML nested too deeply"));
    }
    let Slice { content, open_start, open_end } = Slice::max_open(blocks.into(), true);
    let start = until_table(names, content.first_child(), Node::first_child);
    let end = until_table(names, content.last_child(), Node::last_child);
    Ok(Slice::new(content, open_start.min(start), open_end.min(end)))
}

/// How deep a side may be open: a table (or whatever is `isolating`) is pasted whole, or what is after
/// the caret would go into its last cell.
fn until_table<'a>(
    names: &Names,
    mut node: Option<&'a Node>,
    next: fn(&'a Node) -> Option<&'a Node>,
) -> i64 {
    let mut depth = 0;
    while let Some(at) = node.filter(|at| !at.node_type().is_isolating() && !names.is_table(at)) {
        depth += 1;
        node = next(at);
    }
    depth
}

/// Items without their list, as a browser may copy some of a list's.
fn with_items_in_lists(tree: Element) -> Element {
    let is_item = |node: &&HtmlNode| node.element().is_some_and(|own| own.tag == "li");
    let items: Vec<HtmlNode> = tree.children.iter().filter(is_item).cloned().collect();
    if items.len() < 2 || !tree.children.iter().all(|node| is_item(&node) || is_blank(node)) {
        return tree;
    }
    let list = HtmlNode::Element(Arc::new(Element::new("ul", items)));
    Element { children: vec![list], ..tree }
}
