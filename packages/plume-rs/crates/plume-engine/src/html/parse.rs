//! HTML as other apps put it on the pasteboard, into a tree, without a DOM. Forgiving the way browsers
//! are where it matters for that.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use plume_model::{Error, Result, Str};

use crate::util::{index_of, lower, units};

#[derive(Clone, Debug)]
pub enum HtmlNode {
    Text(Str),
    Element(Arc<Element>),
}

#[derive(Clone, Debug)]
pub struct Element {
    /// Lower case; the tree's own is "#root".
    pub tag: String,
    pub attrs: Vec<(Str, Str)>,
    pub children: Vec<HtmlNode>,
}

impl Element {
    pub fn new(tag: &str, children: Vec<HtmlNode>) -> Element {
        Element { tag: tag.into(), attrs: Vec::new(), children }
    }

    pub fn attr(&self, name: &str) -> Option<&Str> {
        self.attrs.iter().find(|(own, _)| own.is(name)).map(|(_, value)| value)
    }

    pub fn is(&self, tags: &[&str]) -> bool {
        tags.contains(&self.tag.as_str())
    }
}

impl HtmlNode {
    pub fn element(&self) -> Option<&Arc<Element>> {
        if let HtmlNode::Element(element) = self { Some(element) } else { None }
    }

    pub fn text(&self) -> Option<&Str> {
        if let HtmlNode::Text(text) = self { Some(text) } else { None }
    }
}

/// Deeper than any page is, and what walks the tree has a stack for.
const MAX_DEPTH: usize = 2000;

const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

const DROPPED: [&str; 7] = ["script", "style", "title", "head", "template", "noscript", "svg"];

/// Tags that close an open <p>, as the HTML parser does.
const CLOSES_P: [&str; 26] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "div",
    "dl",
    "fieldset",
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
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "ul",
];

/// Latin-1's names, from U+00A0 on.
const LATIN: &str = "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg \
    macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 \
    iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute \
    Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml \
    Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml \
    igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute \
    ucirc uuml yacute thorn yuml";

/// What &#128; to &#159; mean to browsers: Windows-1252.
const WINDOWS: [u16; 32] = [
    0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039,
    0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc,
    0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

static NAMED: LazyLock<HashMap<&str, u16>> = LazyLock::new(|| {
    let latin = LATIN.split_ascii_whitespace().zip(0xa0..);
    let others = [
        ("euro", 0x20ac),
        ("larr", 0x2190),
        ("uarr", 0x2191),
        ("rarr", 0x2192),
        ("darr", 0x2193),
        ("le", 0x2264),
        ("ge", 0x2265),
        ("ne", 0x2260),
        ("minus", 0x2212),
        ("infin", 0x221e),
        ("sbquo", 0x201a),
        ("bdquo", 0x201e),
        ("lsaquo", 0x2039),
        ("rsaquo", 0x203a),
        ("ensp", 0x2002),
        ("emsp", 0x2003),
        ("thinsp", 0x2009),
        ("check", 0x2713),
        ("amp", 0x26),
        ("lt", 0x3c),
        ("gt", 0x3e),
        ("quot", 0x22),
        ("apos", 0x27),
        ("mdash", 0x2014),
        ("ndash", 0x2013),
        ("hellip", 0x2026),
        ("lsquo", 0x2018),
        ("rsquo", 0x2019),
        ("ldquo", 0x201c),
        ("rdquo", 0x201d),
        ("bull", 0x2022),
        ("trade", 0x2122),
        ("zwj", 0x200d),
        ("zwnj", 0x200c),
    ];
    latin.chain(others).collect()
});

pub fn ascii(unit: u16) -> char {
    u8::try_from(unit).map_or('\u{fffd}', char::from)
}

/// What an entity is, its name without the `&` and the `;`.
fn entity(name: &str) -> Option<Vec<u16>> {
    if let Some(number) = name.strip_prefix('#') {
        let hex = number.strip_prefix(['x', 'X']);
        let digits = hex.unwrap_or(number);
        // The most there is has seven digits.
        let digits = digits.trim_start_matches('0');
        let radix = if hex.is_some() { 16 } else { 10 };
        let code = u32::from_str_radix(digits, radix).ok()?;
        if let 0x80..0xa0 = code {
            return Some(vec![WINDOWS[code as usize - 0x80]]);
        }
        return match char::from_u32(code) {
            Some('\0') => None,
            Some(char) => Some(char.encode_utf16(&mut [0; 2]).to_vec()),
            // Half a pair stays one, as `String.fromCodePoint` has it.
            None => u16::try_from(code).ok().map(|half| vec![half]),
        };
    }
    let known = NAMED.get(name).or_else(|| NAMED.get(name.to_ascii_lowercase().as_str()));
    known.map(|unit| vec![*unit])
}

pub fn decode_entities(text: &[u16]) -> Str {
    const AMP: u16 = b'&' as u16;
    let mut out: Vec<u16> = Vec::new();
    let mut at = 0;
    let mut plain = 0;
    while let Some(found) = text[at..].iter().position(|unit| *unit == AMP) {
        let start = at + found;
        at = start + 1;
        let rest = &text[at..];
        let is = |test: fn(&char) -> bool| {
            move |units: &[u16]| units.iter().take_while(|unit| test(&ascii(**unit))).count()
        };
        let length = match rest.first().map(|unit| ascii(*unit)) {
            Some('#') if rest.get(1).is_some_and(|x| matches!(ascii(*x), 'x' | 'X')) => {
                match is(char::is_ascii_hexdigit)(&rest[2..]) {
                    0 => 0,
                    digits => 2 + digits,
                }
            }
            Some('#') => match is(char::is_ascii_digit)(&rest[1..]) {
                0 => 0,
                digits => 1 + digits,
            },
            Some(first) if first.is_ascii_alphabetic() => is(char::is_ascii_alphanumeric)(rest),
            _ => 0,
        };
        if length == 0 || rest.get(length).map(|unit| ascii(*unit)) != Some(';') {
            continue;
        }
        let name: String = rest[..length].iter().map(|unit| ascii(*unit)).collect();
        at += length + 1;
        if let Some(made) = entity(&name) {
            out.extend_from_slice(&text[plain..start]);
            out.extend(made);
            plain = at;
        }
    }
    if plain == 0 {
        return text.into();
    }
    out.extend_from_slice(&text[plain..]);
    out.into()
}

/// JavaScript's `\s`.
fn is_space(unit: u16) -> bool {
    crate::util::trim(&[unit]).is_empty()
}

fn skip_space(source: &[u16], from: usize) -> usize {
    from + source[from..].iter().take_while(|unit| is_space(**unit)).count()
}

fn parse_attrs(source: &[u16]) -> Vec<(Str, Str)> {
    let mut attrs: Vec<(Str, Str)> = Vec::new();
    let in_name = |unit: &u16| {
        !is_space(*unit) && !matches!(ascii(*unit), '"' | '\'' | '<' | '>' | '/' | '=')
    };
    let mut at = 0;
    while let Some(found) = source[at..].iter().position(in_name) {
        let start = at + found;
        let end = start + source[start..].iter().take_while(|unit| in_name(unit)).count();
        at = end;
        let mut value: &[u16] = &[];
        let equals = skip_space(source, end);
        if source.get(equals) == Some(&u16::from(b'=')) {
            let from = skip_space(source, equals + 1);
            match source.get(from).copied() {
                Some(quote) if quote == u16::from(b'"') || quote == u16::from(b'\'') => {
                    let length = source[from + 1..].iter().position(|unit| *unit == quote);
                    if let Some(length) = length {
                        value = &source[from + 1..from + 1 + length];
                        at = from + length + 2;
                    }
                }
                Some(_) => {
                    let bare = |unit: &u16| {
                        !is_space(*unit)
                            && !matches!(ascii(*unit), '"' | '\'' | '=' | '<' | '>' | '`')
                    };
                    let length = source[from..].iter().take_while(|unit| bare(unit)).count();
                    if length > 0 {
                        value = &source[from..from + length];
                        at = from + length;
                    }
                }
                None => {}
            }
        }
        let name: Str = lower(&source[start..end]).into();
        // In JavaScript every object has these already.
        let inherited = [
            "constructor",
            "toString",
            "valueOf",
            "__proto__",
            "hasOwnProperty",
            "isPrototypeOf",
            "propertyIsEnumerable",
            "toLocaleString",
            "__defineGetter__",
            "__defineSetter__",
            "__lookupGetter__",
            "__lookupSetter__",
        ];
        let known = attrs.iter().any(|(own, _)| *own == name);
        if !known && !inherited.iter().any(|own| name.is(own)) {
            attrs.push((name, decode_entities(value)));
        }
    }
    attrs
}

fn find(html: &[u16], unit: u8, from: usize) -> Option<usize> {
    let rest = html.get(from..)?;
    rest.iter().position(|own| *own == u16::from(unit)).map(|at| from + at)
}

/// Where the tag that starts at `from` ends: the first `>` outside quotes, or any when a quote is
/// never closed.
fn tag_end(html: &[u16], from: usize) -> Option<usize> {
    let mut at = from;
    while at < html.len() {
        match ascii(html[at]) {
            '>' => return Some(at),
            quote @ ('"' | '\'') => {
                let before = &html[from.max(at.saturating_sub(8))..at];
                let sign = before.iter().rposition(|unit| !is_space(*unit));
                if sign.is_some_and(|sign| ascii(before[sign]) == '=') {
                    let Some(close) = find(html, quote as u8, at + 1) else { break };
                    at = close;
                }
            }
            _ => {}
        }
        at += 1;
    }
    find(html, b'>', from)
}

struct Tree {
    /// The elements that are open, the root first.
    stack: Vec<Element>,
}

impl Tree {
    fn push(&mut self, node: HtmlNode) {
        if let Some(open) = self.stack.last_mut() {
            open.children.push(node);
        }
    }

    fn is_open(&self, tag: &str) -> bool {
        self.stack.iter().any(|element| element.tag == tag)
    }

    fn shorten(&mut self, to: usize) {
        while self.stack.len() > to
            && let Some(done) = self.stack.pop()
        {
            self.push(HtmlNode::Element(Arc::new(done)));
        }
    }

    /// Closes up to and including the nearest `tag`, not past one of `stops`.
    fn close(&mut self, tag: &str, stops: &[&str]) {
        for index in (1..self.stack.len()).rev() {
            let open = &self.stack[index];
            if open.tag == tag {
                return self.shorten(index);
            }
            if open.is(stops) {
                return;
            }
        }
    }

    fn open(&mut self, tag: String, attrs: Vec<(Str, Str)>) -> Result<()> {
        if CLOSES_P.contains(&tag.as_str()) && self.is_open("p") {
            self.close("p", &["td", "th", "li", "blockquote", "div"]);
        }
        match tag.as_str() {
            "li" => self.close("li", &["ul", "ol"]),
            "td" | "th" => {
                self.close("td", &["tr", "table"]);
                self.close("th", &["tr", "table"]);
            }
            "tr" => self.close("tr", &["table", "thead", "tbody", "tfoot"]),
            "thead" | "tbody" | "tfoot" => {
                for part in ["thead", "tbody", "tfoot"] {
                    self.close(part, &["table"]);
                }
            }
            _ => {}
        }
        let is_void = VOID.contains(&tag.as_str());
        let element = Element { tag, attrs, children: Vec::new() };
        if is_void {
            self.push(HtmlNode::Element(Arc::new(element)));
        } else {
            if self.stack.len() > MAX_DEPTH {
                return Err(Error::range("HTML nested too deeply"));
            }
            self.stack.push(element);
        }
        Ok(())
    }
}

/// The tree, and how deep it goes.
pub fn parse_html_tree(html: &[u16]) -> Result<(Element, usize)> {
    let mut tree = Tree { stack: vec![Element::new("#root", Vec::new())] };
    let mut deepest = 0;
    let mut at = 0;
    while at < html.len() {
        deepest = deepest.max(tree.stack.len());
        let lt = find(html, b'<', at);
        let text_end = lt.unwrap_or(html.len());
        if text_end > at {
            tree.push(HtmlNode::Text(decode_entities(&html[at..text_end])));
        }
        let Some(lt) = lt else { break };
        if html[lt..].starts_with(&units("<!--")) {
            // Windows puts line ends after what was copied, which are no space of it.
            if html[lt..].starts_with(&units("<!--EndFragment-->")) {
                break;
            }
            at = index_of(html, &units("-->"), lt + 4).map_or(html.len(), |end| end + 3);
            continue;
        }
        let closing = html.get(lt + 1) == Some(&u16::from(b'/'));
        let start = lt + 1 + usize::from(closing);
        // A tag's name is looked for in so many units.
        let most = html.len().min(lt + 128);
        let named = html.get(start..most).unwrap_or_default().iter().enumerate();
        let named = named.take_while(|(i, unit)| {
            let char = ascii(**unit);
            char.is_ascii_alphabetic()
                || (*i > 0 && (char.is_ascii_digit() || matches!(char, ':' | '-')))
        });
        let name: String = named.map(|(_, unit)| ascii(*unit).to_ascii_lowercase()).collect();
        let after = start + name.len();
        let stop = if name.is_empty() { None } else { tag_end(html, after) };
        let Some(stop) = stop else {
            if html.get(lt + 1).is_some_and(|unit| matches!(ascii(*unit), '!' | '?')) {
                at = find(html, b'>', lt).map_or(html.len(), |end| end + 1);
            } else {
                tree.push(HtmlNode::Text("<".into()));
                at = lt + 1;
            }
            continue;
        };
        at = stop + 1;
        if closing {
            if name == "p" && !tree.is_open("p") {
                tree.open("p".into(), Vec::new())?;
            }
            if name == "br" {
                tree.open("br".into(), Vec::new())?;
            } else {
                tree.close(&name, &[]);
            }
            continue;
        }
        if DROPPED.contains(&name.as_str()) {
            at = closing_tag(html, &name, at)
                .and_then(|end| find(html, b'>', end))
                .map_or(html.len(), |end| end + 1);
            continue;
        }
        let inside = &html[after..stop];
        let inside = inside.strip_suffix(&[u16::from(b'/')]).unwrap_or(inside);
        tree.open(name, parse_attrs(inside))?;
    }
    tree.shorten(1);
    let root = tree.stack.pop().ok_or_else(|| Error::missing("a tree"))?;
    Ok((root, deepest))
}

/// Where `</name` is, in any case. Compared in the text itself: some letters are longer in lower case.
fn closing_tag(html: &[u16], name: &str, from: usize) -> Option<usize> {
    let mut at = from;
    loop {
        let lt = find(html, b'<', at)?;
        let rest = html[lt + 1..].iter().take(name.len() + 1);
        if rest
            .map(|unit| ascii(*unit).to_ascii_lowercase())
            .eq(['/'].into_iter().chain(name.chars()))
        {
            return Some(lt);
        }
        at = lt + 1;
    }
}
