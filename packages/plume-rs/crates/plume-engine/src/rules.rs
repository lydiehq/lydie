//! Input rules. One runs after the text is in the document: the native view has already shown it.

use std::sync::Arc;

use plume_model::{Error, MarkType, Node, NodeType, Object, Result, Str, Value};
use plume_state::{EditorState, Meta, Selection, Transaction};
use plume_transform::{BlockAttrs, Mappable, MarkSelector, StepMap, can_join, find_wrapping};

use crate::addresses::address_of;
use crate::commands::{caret_after_block, state_after};
use crate::definition::values::{Groups, parse_reference, read_attributes, read_matched};
use crate::definition::{Preset, Rule};
use crate::grid::takes_block;
use crate::names::{MarkRole, Names, NodeRole};
use crate::util::{OBJECT, attr, index_of, nullish, to_number, trim, units};

const LOOK_BACK: i64 = 500;
const NO_ATTRS: Value = Value::Null;

/// The block's last text before `end`, U+FFFC for each position an inline node takes: a place in it is
/// as far from the caret as the position it stands for.
fn text_before(block: &Node, end: i64) -> Result<Vec<u16>> {
    let mut text = Vec::new();
    let first = (end - LOOK_BACK).max(0);
    block.nodes_between(first, end, |node, pos, _, _| {
        match node.text() {
            Some(own) => text.extend_from_slice(&own.slice((first - pos).max(0), end - pos)),
            None => text.resize(text.len() + node.node_size() as usize, OBJECT),
        }
        false
    })?;
    let extra = text.len().saturating_sub(LOOK_BACK as usize);
    Ok(text.split_off(extra))
}

pub struct Ruled<'a> {
    pub tr: Transaction,
    pub rule: &'a Rule,
}

impl Rule {
    /// What it does is part of the typing: no undo step of its own, and Backspace does not take it back.
    pub fn is_part_of_typing(&self) -> bool {
        self.kind == "autolink"
    }
}

/// The meta of what a rule made, which a shared page takes as an undo step of its own.
pub const INPUT_RULE: &str = "inputRule";

/// The history puts what is appended to a transaction in the step before it.
fn part_of_typing(state: &EditorState, mut tr: Transaction) -> Transaction {
    tr.put_meta("appendedTransaction", Meta::Transaction(Arc::new(state.tr())));
    tr
}

/// What a pattern found, and where.
struct Found {
    groups: Groups,
    /// Where in the text looked at it begins.
    index: usize,
    len: i64,
}

fn find(rule: &Rule, text: &[u16]) -> Option<Found> {
    let found = rule.pattern.find_from_ucs2(text, 0).next()?;
    let groups = found.groups().map(|group| group.map(|at| Str::from(&text[at]))).collect();
    Some(Found { groups, index: found.start(), len: found.range().len() as i64 })
}

/// What the first rule that matches and applies makes of the text before the caret. `typing` is whether
/// those that are part of the typing count.
pub fn run_input_rules<'a>(
    preset: &'a Preset,
    state: &EditorState,
    typing: bool,
) -> Result<Option<Ruled<'a>>> {
    let selection = state.selection();
    let caret = selection.from_pos();
    let block = caret.parent();
    if !selection.is_empty()
        || !block.is_textblock()
        || block.node_type().spec().get("code").truthy()
    {
        return Ok(None);
    }
    // Markdown typed in inline code stays text. Its code mark says `code: true`; a schema whose does
    // not has the role.
    let code = preset.names.mark(MarkRole::Code);
    let is_code =
        |mark_type: MarkType| mark_type.spec().get("code").truthy() || Some(mark_type) == code;
    let typed = caret.node_before()?;
    if typed.is_some_and(|node| node.marks().iter().any(|mark| is_code(mark.mark_type()))) {
        return Ok(None);
    }
    let before = text_before(block, caret.parent_offset())?;
    for rule in preset.rules.iter().filter(|rule| typing || !rule.is_part_of_typing()) {
        let Some(found) = find(rule, &before) else { continue };
        let start = caret.pos() - found.len;
        if let Some(tr) = handle(&preset.names, rule, state, &found, start, caret.pos())? {
            let tr = if rule.is_part_of_typing() {
                part_of_typing(state, tr)
            } else {
                let mut tr = tr;
                tr.set_meta(INPUT_RULE, true);
                tr
            };
            return Ok(Some(Ruled { tr, rule }));
        }
    }
    Ok(None)
}

/// Return and a line break end a word as a space does: `made` is what the key did in `before`, `state`
/// what came of it.
pub fn link_before_break(
    preset: &Preset,
    before: &EditorState,
    made: &Transaction,
    state: &EditorState,
) -> Result<Option<Transaction>> {
    if !made.doc_changed() {
        return Ok(None);
    }
    let end = made.mapping.map(before.selection().from(), -1);
    let place = state.doc().resolve(end)?;
    let block = place.parent();
    if !block.is_textblock()
        || block.node_type().spec().get("code").truthy()
        || state.selection().from() <= end
    {
        return Ok(None);
    }
    let mut text = text_before(block, place.parent_offset())?;
    text.push(u16::from(b'\n'));
    for rule in preset.rules.iter().filter(|rule| rule.is_part_of_typing()) {
        let Some(found) = find(rule, &text) else { continue };
        let start = end + 1 - found.len;
        if let Some(tr) = handle(&preset.names, rule, state, &found, start, end)? {
            return Ok(Some(part_of_typing(state, tr)));
        }
    }
    Ok(None)
}

/// Whether a rule fires on Return typed as a newline at the end of the text before the caret, and
/// takes it in.
pub fn fires_on_return(preset: &Preset, state: &EditorState) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    if preset.rules.is_empty()
        || !selection.is_empty()
        || !from.parent().is_textblock()
        || from.parent().node_type().spec().get("code").truthy()
    {
        return Ok(false);
    }
    let mut typed = state.tr();
    typed.insert_text("\n")?;
    let Some(Ruled { tr, .. }) = run_input_rules(preset, &state_after(state, &typed)?, false)?
    else {
        return Ok(false);
    };
    // Only a rule that takes the newline in (a block rule) counts; a link before it does not.
    Ok(tr.mapping.map(from.pos() + 1, -1) <= tr.mapping.map(from.pos(), 1))
}

/// The transaction a rule made with what plugins appended to it, and the selection before it.
pub struct AppliedRule {
    pub name: Str,
    pub made: Vec<Arc<Transaction>>,
    pub selection: Selection,
}

/// Backspace right after a rule takes it back and leaves what was typed.
pub fn undo_input_rule(state: &EditorState, applied: &AppliedRule) -> Result<Transaction> {
    let mut tr = state.tr();
    for done in applied.made.iter().rev() {
        for (step, doc) in done.steps.iter().zip(&done.docs).rev() {
            tr.step(step.invert(doc)?)?;
        }
    }
    let selection = applied.selection.map(&tr.doc, &StepMap::empty())?;
    tr.set_selection(selection)?;
    Ok(tr)
}

type Made = Result<Option<Transaction>>;

fn handle(
    names: &Names,
    rule: &Rule,
    state: &EditorState,
    found: &Found,
    start: i64,
    end: i64,
) -> Made {
    let groups = &found.groups;
    let params = &rule.params;
    let attrs = || -> Result<Option<Object>> {
        let Some((each, node)) = params.attributes() else { return Ok(None) };
        read_attributes(each, |value| read_matched(value, groups, names, node).map(Some))
    };
    let group = |index: i64| usize::try_from(index).ok().and_then(|at| groups.get(at)?.as_ref());
    match rule.kind {
        "textblock" => textblock(state, params.node("node")?, attrs()?, start, end),
        "wrap" => {
            let continues = params.text("continues");
            wrap(state, params.node("node")?, attrs()?, continues, start, end)
        }
        "mark" => mark(state, params.mark("mark")?, group(1), group(2), end),
        "replace" => {
            let node_type = params.node("node")?;
            let range = group(params.integer("range").unwrap_or(0));
            let from = end - range.map_or(0, |range| range.len() as i64);
            if !takes_block(names, &state.doc().resolve(from)?, node_type)? {
                return Ok(None);
            }
            let given = match params.integer("reference") {
                Some(reference) => {
                    parse_reference(group(reference).map_or(&[][..], |text| text)).attrs()
                }
                None => crate::commands::value_of(&attrs()?),
            };
            let inner = params.integer("text").and_then(group).filter(|text| !text.is_empty());
            let inner = inner.map(|text| state.schema().text(text.clone(), None)).transpose()?;
            let node = node_type.create(&given, inner.map(Into::into), None)?;
            let mut tr = state.tr();
            tr.replace_with(from, end, node)?;
            if !node_type.is_inline() {
                caret_after_block(&mut tr)?;
            }
            Ok(Some(tr))
        }
        "replaceBlock" => {
            let reference = group(params.integer("reference").unwrap_or(-1));
            replace_block(names, state, params.node("node")?, reference, start, end)
        }
        "rule" => {
            let node_type = params.node("node")?;
            if !takes_block(names, &state.doc().resolve(start)?, node_type)? {
                return Ok(None);
            }
            let mut tr = state.tr();
            tr.insert(start - 1, node_type.create(&NO_ATTRS, None, None)?)?;
            tr.delete(start + 1, end + 1)?;
            Ok(Some(tr))
        }
        "convert" => {
            convert(state, params.node("node")?, params.node("from")?, attrs()?, start, end)
        }
        "link" => {
            let not = params.maybe_mark("not");
            link(state, params.mark("mark")?, not, group(0), group(1), start, end)
        }
        "autolink" => {
            let not = params.maybe_mark("not");
            autolink(state, params.mark("mark")?, not, found, start, end)
        }
        kind => Err(Error::missing(kind)),
    }
}

fn textblock(
    state: &EditorState,
    node_type: NodeType,
    attrs: Option<Object>,
    start: i64,
    end: i64,
) -> Made {
    let place = state.doc().resolve(start)?;
    let (from, to) = (place.index(-1)?, place.index_after(-1)?);
    if !place.node(-1)?.can_replace_with(from, to, node_type, None)? {
        return Ok(None);
    }
    let attrs = crate::commands::value_of(&attrs);
    let mut tr = state.tr();
    tr.delete(start, end)?;
    tr.set_block_type(start, start, node_type, BlockAttrs::Same(&attrs))?;
    Ok(Some(tr))
}

/// `continues`: joined to a list before it only when the number typed is the next one.
fn wrap(
    state: &EditorState,
    node_type: NodeType,
    attrs: Option<Object>,
    continues: Option<&Str>,
    start: i64,
    end: i64,
) -> Made {
    let given = crate::commands::value_of(&attrs);
    let mut tr = state.tr();
    tr.delete(start, end)?;
    let place = tr.doc.resolve(start)?;
    let Some(range) = place.block_range(&place) else { return Ok(None) };
    let Some(wrapping) = find_wrapping(&range, node_type, &given)? else { return Ok(None) };
    tr.wrap(&range, &wrapping)?;
    let before = tr.doc.resolve(start - 1)?.node_before()?;
    let before = before.filter(|before| before.node_type() == node_type);
    if let Some(before) = before
        && can_join(&tr.doc, start - 1)?
    {
        let goes_on = match (continues, &attrs) {
            (Some(name), Some(attrs)) => {
                let first = attr(before.attrs(), name);
                let first = if nullish(first) { 1.0 } else { to_number(first) };
                let next = before.child_count() as f64 + first;
                matches!(attrs.get(name), Some(Value::Number(typed)) if *typed == next)
            }
            _ => true,
        };
        if goes_on {
            tr.join(start - 1, 1)?;
        }
    }
    Ok(Some(tr))
}

/// The pattern's first group is the text with its delimiters, the second the text inside.
fn mark(
    state: &EditorState,
    mark_type: MarkType,
    whole: Option<&Str>,
    inner: Option<&Str>,
    end: i64,
) -> Made {
    let filled = |text: Option<&Str>| text.filter(|text| !text.is_empty()).cloned();
    let (Some(whole), Some(inner)) = (filled(whole), filled(inner)) else { return Ok(None) };
    let from = end - whole.len() as i64;
    let open = index_of(&whole, &inner, 0).map_or(-1, |at| at as i64);
    let place = state.doc().resolve(from)?;
    if !place.parent().node_type().allows_mark_type(mark_type) {
        return Ok(None);
    }
    let length = inner.len() as i64;
    let mut tr = state.tr();
    tr.delete(from + open + length, end)?;
    tr.delete(from, from + open)?;
    tr.add_mark(from, from + length, &mark_type.create(&NO_ATTRS)?)?;
    tr.remove_stored_mark_type(mark_type)?;
    Ok(Some(tr))
}

/// A line that is nothing but the match becomes the block, and the caret goes to the next.
fn replace_block(
    names: &Names,
    state: &EditorState,
    node_type: NodeType,
    reference: Option<&Str>,
    start: i64,
    end: i64,
) -> Made {
    let place = state.doc().resolve(start)?;
    let depth = place.depth();
    if start != place.start(depth)?
        || end != place.end(depth)?
        || !takes_block(names, &place, node_type)?
    {
        return Ok(None);
    }
    let before = place.before(depth)?;
    let reference = parse_reference(trim(reference.map_or(&[][..], |text| text)));
    let node = node_type.create(&reference.attrs(), None, None)?;
    let mut tr = state.tr();
    tr.replace_with(before, place.after(depth)?, node)?;
    // There is always a line to go on in after the last block.
    if let Some(paragraph) = names.node(NodeRole::Paragraph)
        && before + 1 == tr.doc.content().size()
    {
        tr.insert(before + 1, paragraph.create(&NO_ATTRS, None, None)?)?;
    }
    let caret = Selection::near(&tr.doc.resolve(before + 1)?, 1)?;
    tr.set_selection(caret)?;
    Ok(Some(tr))
}

/// The nearest `from` around the block becomes the node; without one the block is wrapped in it.
fn convert(
    state: &EditorState,
    node_type: NodeType,
    from: NodeType,
    attrs: Option<Object>,
    start: i64,
    end: i64,
) -> Made {
    let attrs = crate::commands::value_of(&attrs);
    let place = state.doc().resolve(start)?;
    let mut tr = state.tr();
    tr.delete(start, end)?;
    for depth in (1..place.depth()).rev() {
        if place.node(depth)?.node_type() == from {
            tr.set_node_markup(place.before(depth)?, Some(node_type), &attrs, None)?;
            return Ok(Some(tr));
        }
    }
    let place = tr.doc.resolve(start)?;
    let Some(range) = place.block_range(&place) else { return Ok(None) };
    let Some(wrapping) = find_wrapping(&range, node_type, &attrs)? else { return Ok(None) };
    tr.wrap(&range, &wrapping)?;
    Ok(Some(tr))
}

/// The pattern's first group is the word before the space typed, which becomes a link when it is an
/// address and no `not` mark is on it. The space is in no link that ends there, where links are inclusive.
fn autolink(
    state: &EditorState,
    link: MarkType,
    not: Option<MarkType>,
    found: &Found,
    start: i64,
    end: i64,
) -> Made {
    let doc = state.doc();
    let first = doc.resolve(start)?;
    if !first.parent().node_type().allows_mark_type(link) {
        return Ok(None);
    }
    let mut tr = state.tr();
    let last = doc.resolve(end)?;
    if end - start == found.len
        && let Some(before) = last.node_before()?
        && let Some(typed) = before.marks().iter().find(|mark| mark.mark_type() == link)
        && !last.node_after()?.is_some_and(|after| after.marks().contains(typed))
    {
        tr.remove_mark(end - 1, end, MarkSelector::Type(link))?;
        tr.remove_stored_mark_type(link)?;
    }
    let (Some(Some(whole)), Some(Some(word))) = (found.groups.first(), found.groups.get(1)) else {
        return Err(crate::util::missing("the word"));
    };
    let from = start + index_of(whole, word, 0).map_or(-1, |at| at as i64);
    // One longer than the text looked at.
    let cut = found.index == 0 && start > first.start(first.depth())?;
    if let Some(address) = address_of(word).filter(|_| !cut) {
        let (a, b) = (from + address.range.start as i64, from + address.range.end as i64);
        let refused = match not {
            Some(not) => doc.range_has_mark_type(a, b, not)?,
            None => false,
        };
        if !refused && !doc.range_has_mark_type(a, b, link)? {
            let href = Str::from(address.href);
            tr.add_mark(a, b, &link.create(&Value::object([("href", href.into())]))?)?;
        }
    }
    Ok(tr.doc_changed().then_some(tr))
}

/// The pattern's first group is the address, which becomes a link where no `not` mark is.
fn link(
    state: &EditorState,
    link: MarkType,
    not: Option<MarkType>,
    whole: Option<&Str>,
    url: Option<&Str>,
    start: i64,
    end: i64,
) -> Made {
    let (Some(whole), Some(url)) = (whole, url) else {
        return Err(crate::util::missing("the address"));
    };
    let from = start + index_of(whole, url, 0).map_or(-1, |at| at as i64);
    let to = from + url.len() as i64;
    let doc = state.doc();
    if to > end || doc.range_has_mark_type(from, to, link)? {
        return Ok(None);
    }
    if let Some(not) = not
        && doc.range_has_mark_type(from, to, not)?
    {
        return Ok(None);
    }
    if !doc.resolve(from)?.parent().node_type().allows_mark_type(link) {
        return Ok(None);
    }
    let href: Str = if url.starts_with(&units("www.")) {
        [units("https://"), url.to_vec()].concat().into()
    } else {
        url.clone()
    };
    let mut tr = state.tr();
    tr.add_mark(from, to, &link.create(&Value::object([("href", href.into())]))?)?;
    Ok(Some(tr))
}
