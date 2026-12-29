//! The tests of `@tiptap/y-tiptap` (packages/y-tiptap at 484adbeeb1, which is 3.3.2; MIT) that are about what
//! the binding does, under their own names. Not here: snapshots, the plugins' life in a view, and what a DOM
//! draws. Three say what Plume's binding does where it differs: only the block that changed is read again, and
//! a page is opened as its blocks are and not fitted to the schema. Where a test's writer types into an editor, that is a transaction of a session here.

use std::sync::{Arc, LazyLock};

use plume_model::{Fragment, Mark, Node, Result, Schema, Slice, Str, Value};
use plume_state::{EditorState, Selection, StateConfig, Transaction};
use plume_transform::Step;
use plume_yjs::{Any, Doc, Insert, New, Origin, TypeId, TypeKind};

use super::{Binding, Mapped, Mapping};
use crate::definition::{LoadOptions, load_definition};
use crate::session::shared::{SharedConfig, SharedOutput, replace_changed_children};
use crate::session::{Session, SessionConfig};

const NODES: &str = r#"
    "doc": {"content": "block+"},
    "paragraph": {"content": "inline*", "group": "block"},
    "blockquote": {"content": "block+", "group": "block", "defining": true},
    "heading": {"attrs": {"level": {"default": 1}}, "content": "inline*", "group": "block", "defining": true},
    "hard_break": {"inline": true, "group": "inline", "selectable": false},
    "text": {"group": "inline"}"#;
const MARKS: &str = r#"
    "link": {"attrs": {"href": {}, "title": {"default": null}}, "inclusive": false},
    "em": {}, "strong": {},
    "comment": {"attrs": {"id": {"default": null}}, "excludes": ""}"#;

fn schema_of(nodes: &str, marks: &str) -> Schema {
    let spec = format!("{{\"nodes\": {{{nodes}}}, \"marks\": {{{marks}}}}}");
    Schema::new(&Value::parse(&spec).unwrap()).unwrap()
}

/// `tests/utils/testSchema.ts`
static BASIC: LazyLock<Schema> = LazyLock::new(|| schema_of(NODES, MARKS));

fn node(schema: Schema, name: &str, attrs: &str, children: Vec<Node>) -> Node {
    let attrs = if attrs.is_empty() { Value::Null } else { Value::parse(attrs).unwrap() };
    schema.node(name, &attrs, Some(Fragment::from_nodes(children)), None).unwrap()
}

fn text(schema: Schema, own: &str, marks: &[Mark]) -> Vec<Node> {
    if own.is_empty() { Vec::new() } else { vec![schema.text(own, Some(marks)).unwrap()] }
}

fn p(own: &str) -> Node {
    node(*BASIC, "paragraph", "", text(*BASIC, own, &[]))
}

fn quote(children: Vec<Node>) -> Node {
    node(*BASIC, "blockquote", "", children)
}

fn heading(level: u32, own: &str) -> Node {
    node(*BASIC, "heading", &format!("{{\"level\":{level}}}"), text(*BASIC, own, &[]))
}

fn doc(children: Vec<Node>) -> Node {
    let schema = children[0].node_type().schema();
    node(schema, "doc", "", children)
}

fn mark(schema: Schema, name: &str, attrs: &str) -> Mark {
    let attrs = if attrs.is_empty() { Value::Null } else { Value::parse(attrs).unwrap() };
    schema.mark_type(name).unwrap().create(&attrs).unwrap()
}

/// `Node.toString`
fn shown(node: &Node) -> String {
    String::from_utf16(&node.debug_text()).unwrap()
}

/// One replica: a session on a page, on the definition with none of its plugins.
struct Writer {
    session: Session,
    last: Option<SharedOutput>,
}

const FIELD: &str = "prosemirror";

impl Writer {
    fn open(client: u64, schema: Schema, state: Option<&[u8]>, guard: bool) -> Writer {
        const STANDARD: &str = include_str!("../../../../../plume/definitions/standard.json");
        let mut definition = Value::parse(STANDARD).unwrap().as_object().unwrap().as_ref().clone();
        definition.set("always".into(), Value::array(Vec::new()));
        definition.set("rules".into(), Value::array(Vec::new()));
        let options = LoadOptions { schema: Some(schema) };
        let preset = load_definition(&Value::Object(definition.into()), &options);
        let preset = preset.unwrap_or_else(|issues| panic!("{issues:?}"));
        let mut page = Doc::new(client);
        if let Some(state) = state {
            page.transact(|page| page.apply_update(state)).unwrap();
        }
        let config = SessionConfig {
            preset: Arc::new(preset),
            doc: None,
            history: false,
            mac: true,
            editable: true,
            placeholder: None,
            clock: Some(Arc::new(|| 1000)),
        };
        let shared = SharedConfig {
            doc: page,
            fragment: FIELD.into(),
            user: Value::Undefined,
            focused: true,
            guard,
        };
        Writer { session: Session::open_shared(config, shared).unwrap(), last: None }
    }

    fn new(client: u64) -> Writer {
        Writer::open(client, *BASIC, None, false)
    }

    /// On the page of `prosemirrorToYXmlFragment(content)`.
    fn on(client: u64, schema: Schema, content: &Node, guard: bool) -> Writer {
        Writer::open(client, schema, Some(&page_of(content, |_, _| {})), guard)
    }

    fn doc(&self) -> Node {
        self.session.state().doc().clone()
    }

    fn selection(&self) -> Selection {
        self.session.state().selection().clone()
    }

    fn dispatch(&mut self, make: impl FnOnce(&mut Transaction) -> Result<()>) {
        let mut tr = self.session.state().tr();
        make(&mut tr).unwrap();
        self.session.transact(tr).unwrap();
        self.last = Some(self.session.take_shared().unwrap());
    }

    fn select(&mut self, anchor: i64, head: i64) {
        self.dispatch(|tr| tr.set_selection(Selection::text_at(&tr.doc.clone(), anchor, head)?));
    }

    fn insert_text(&mut self, own: &str, at: i64) {
        self.dispatch(|tr| tr.insert_text_at(own, at, at));
    }

    fn replace_all(&mut self, content: Vec<Node>) {
        self.dispatch(|tr| {
            let size = tr.doc.content().size();
            tr.replace_with(0, size, Fragment::from_nodes(content))
        });
    }

    fn command(&mut self, name: &str) -> bool {
        let intent = Value::object([("type", "command".into()), ("name", name.into())]);
        let handled = self.session.dispatch(&intent).unwrap().handled;
        self.last = Some(self.session.take_shared().unwrap());
        handled
    }

    fn undo(&mut self) -> bool {
        self.command("undo")
    }

    fn redo(&mut self) -> bool {
        self.command("redo")
    }

    fn state(&mut self) -> Vec<u8> {
        self.session.page_state(None).unwrap()
    }

    fn take(&mut self, update: &[u8]) {
        self.session.apply_updates(&[update.to_vec()]).unwrap();
        self.last = Some(self.session.take_shared().unwrap());
    }

    /// Someone without an editor writes to the page.
    fn raw(&mut self, edit: impl FnOnce(&mut Doc, TypeId) -> Result<()>) {
        let mut page = Doc::new(999);
        page.apply_update(&self.state()).unwrap();
        let root = page.get_xml_fragment(FIELD).unwrap();
        page.transact(|page| edit(page, root)).unwrap();
        self.take(&page.encode_state(None).unwrap());
    }

    fn page(&mut self) -> (Doc, TypeId) {
        let mut page = Doc::new(998);
        page.apply_update(&self.state()).unwrap();
        let root = page.get_xml_fragment(FIELD).unwrap();
        (page, root)
    }

    /// What a new reader of the page sees.
    fn read(&mut self) -> Node {
        let schema = self.doc().node_type().schema();
        Writer::open(997, schema, Some(&self.state()), false).doc()
    }

    fn written(&self) -> usize {
        self.last.as_ref().map_or(0, |last| last.yjs.len())
    }
}

/// The page a document is written to, by another client.
fn page_of(content: &Node, prepare: impl FnOnce(&mut Doc, TypeId)) -> Vec<u8> {
    let schema = content.node_type().schema();
    let mut binding = Binding::new(Doc::new(500), FIELD.into(), schema, false, 0).unwrap();
    let root = binding.root;
    binding.transact(Origin::NONE, |own| own.update_fragment(root, content)).unwrap();
    prepare(&mut binding.doc, root);
    binding.doc.encode_state(None).unwrap()
}

fn sync(a: &mut Writer, b: &mut Writer) {
    b.take(&a.state());
    a.take(&b.state());
}

/// The ids of a list's types.
fn ids(page: &Doc, of: TypeId) -> Vec<plume_yjs::Id> {
    page.child_types(of).into_iter().map(|id| page.id_of(id).unwrap()).collect()
}

thread_local! {
    /// How many times more what the binding does in a change goes well, and whether it fails once or from there on.
    static PLANTED: std::cell::Cell<(i64, bool)> = const { std::cell::Cell::new((i64::MAX, true)) };
}

/// The error of `an_error_in_the_middle_of_a_change_loses_nothing`.
pub(super) fn planted() -> Result<()> {
    let (left, once) = PLANTED.get();
    if left == i64::MAX {
        return Ok(());
    }
    PLANTED.set((left - 1, once));
    if left == 0 || (left < 0 && !once) { Err(crate::util::other("planted")) } else { Ok(()) }
}

fn insert_in(page: &mut Doc, id: TypeId, at: u64, own: &str) -> Result<()> {
    page.text_insert(id, at, Insert::Text(own.into()), None)
}

mod concurrent_block_start {
    use super::*;

    struct Scenario<'a> {
        edit: &'a dyn Fn(&mut Writer),
        expected: [&'a str; 2],
        in_quote: bool,
        marks: Vec<Mark>,
        leading: &'a [&'a str],
    }

    impl<'a> Scenario<'a> {
        fn new(edit: &'a dyn Fn(&mut Writer), expected: [&'a str; 2]) -> Scenario<'a> {
            Scenario { edit, expected, in_quote: false, marks: Vec::new(), leading: &[] }
        }
    }

    fn split(writer: &mut Writer) {
        let from = writer.selection().from();
        writer.dispatch(|tr| tr.split(from, 1, None));
    }

    /// What pasting blocks at the start of a line does: the last one's text runs into the line.
    fn paste(first: Node, last: &'static str) -> impl Fn(&mut Writer) {
        move |writer| {
            let content = Fragment::from_nodes(vec![first.clone(), p(last)]);
            let from = writer.selection().from();
            let open = if first.is_textblock() { 1 } else { 0 };
            let slice = Slice::new(content, open, 1);
            writer.dispatch(|tr| tr.replace(from, from, &slice));
        }
    }

    /// `keeps typing in the original paragraph after … at its start`
    fn keeps_typing(scenario: Scenario) {
        let Scenario { edit, expected, in_quote, marks, leading } = scenario;
        let with_target = |own: &str| {
            let target = node(*BASIC, "paragraph", "", text(*BASIC, own, &marks));
            let target = if in_quote { quote(vec![target]) } else { target };
            doc(vec![p("Before"), target, p("After"), p("Last")])
        };
        let original = with_target("target");
        let mut first = Writer::on(1, *BASIC, &original, false);
        let mut second = Writer::open(2, *BASIC, Some(&first.state()), false);
        let parent = |page: &Doc, root| if in_quote { page.child_types(root)[1] } else { root };
        let index = usize::from(!in_quote);
        let (page, root) = first.page();
        let target = ids(&page, parent(&page, root))[index];
        let at = original.child(0).unwrap().node_size() + if in_quote { 2 } else { 1 };
        first.select(at, at);
        edit(&mut first);
        second.insert_text("!", at + 1);
        sync(&mut first, &mut second);
        for writer in [&first, &second] {
            let doc = writer.doc();
            let of = if in_quote { doc.child(1).unwrap().clone() } else { doc };
            let own: Vec<String> = of
                .children()
                .map(|own| String::from_utf16(&own.text_content().unwrap()).unwrap())
                .collect();
            let wanted: Vec<&str> = if in_quote {
                expected.to_vec()
            } else {
                [leading, &["Before"], &expected, &["After", "Last"]].concat()
            };
            assert_eq!(own, wanted);
        }
        let (page, root) = first.page();
        assert_eq!(ids(&page, parent(&page, root))[index + 1 + leading.len()], target);
        assert!(first.undo());
        sync(&mut first, &mut second);
        assert_eq!(first.doc(), with_target("t!arget"));
        assert_eq!(second.doc(), with_target("t!arget"));
    }

    #[test]
    fn pressing_enter() {
        keeps_typing(Scenario::new(&split, ["", "t!arget"]));
    }

    #[test]
    fn pressing_enter_in_a_blockquote() {
        keeps_typing(Scenario { in_quote: true, ..Scenario::new(&split, ["", "t!arget"]) });
    }

    #[test]
    fn pasting_two_paragraphs() {
        let edit = paste(p("First"), "Prefix:");
        keeps_typing(Scenario::new(&edit, ["First", "Prefix:t!arget"]));
    }

    #[test]
    fn pasting_two_paragraphs_before_text_with_overlapping_comment_marks() {
        let edit = paste(p("First"), "Prefix:");
        let marks = ["one", "two"].map(|id| mark(*BASIC, "comment", &format!("{{\"id\":{id:?}}}")));
        let own = Scenario::new(&edit, ["First", "Prefix:t!arget"]);
        keeps_typing(Scenario { marks: marks.to_vec(), ..own });
    }

    #[test]
    fn splitting_and_filling_the_new_paragraph_in_one_transaction() {
        let edit = |writer: &mut Writer| {
            let start = writer.selection().from();
            writer.dispatch(|tr| {
                tr.split(start, 1, None)?;
                tr.insert_text_at("target", start, start)
            });
        };
        keeps_typing(Scenario::new(&edit, ["target", "t!arget"]));
    }

    #[test]
    fn splitting_after_another_step_inserts_a_heading() {
        let edit = |writer: &mut Writer| {
            writer.dispatch(|tr| {
                tr.insert(0, heading(1, "Title"))?;
                let from = tr.selection()?.from();
                tr.split(from, 1, None)
            });
        };
        keeps_typing(Scenario { leading: &["Title"], ..Scenario::new(&edit, ["", "t!arget"]) });
    }

    /// `preserves a legacy Yjs paragraph after concurrent …`
    fn preserves_a_legacy_paragraph(alignment: &str) {
        let nodes = NODES
            .replace(
                r#""paragraph": {"#,
                r#""paragraph": {"attrs": {"id": {"default": null}, "label": {"default": null}, "alignment": {"default": "left"}}, "#,
            )
            .replace(
                r#""hard_break": {"#,
                r#""hard_break": {"attrs": {"kind": {"default": "normal"}}, "#,
            );
        let schema = schema_of(&nodes, MARKS);
        let line = |own: &str| node(schema, "paragraph", "", text(schema, own, &[]));
        let children = [
            text(schema, "target", &[]),
            vec![node(schema, "hard_break", "", Vec::new())],
            text(schema, "tail", &[]),
        ];
        let target = r#"{"id":"original","label":"remove"}"#;
        let target = node(schema, "paragraph", target, children.concat());
        let state = page_of(&doc(vec![target]), |page, root| {
            let original = page.child_types(root)[0];
            page.map_delete(original, &"alignment".into()).unwrap();
            let own_break = page.child_types(original)[1];
            page.map_delete(own_break, &"kind".into()).unwrap();
        });
        let mut first = Writer::open(10, schema, Some(&state), false);
        let mut second = Writer::open(1, schema, Some(&state), false);
        let (page, root) = first.page();
        let original = ids(&page, root)[0];
        let held = ids(&page, page.child_types(root)[0]);
        assert_eq!(first.doc().child(0).unwrap().attr("alignment").to_json(), "\"left\"");
        first.select(1, 1);
        first.dispatch(|tr| {
            let content = Fragment::from_nodes(vec![line("First"), line("Prefix")]);
            tr.replace(1, 1, &Slice::new(content, 1, 1))?;
            let at = tr.doc.child(0)?.node_size();
            tr.set_node_markup(at, None, &Value::object([("id", "new".into())]), None)
        });
        let kept = |writer: &mut Writer| {
            let (page, root) = writer.page();
            let own = page.child_types(root)[1];
            let own_break = page.child_types(own)[1];
            page.map_get(own, &"alignment".into()).is_none()
                && page.map_get(own_break, &"kind".into()).is_none()
        };
        assert!(kept(&mut first));
        let at = first.doc().child(0).unwrap().node_size() + 2;
        first.insert_text("?", at);
        assert!(kept(&mut first));
        second.dispatch(|tr| {
            tr.insert_text_at("!", 2, 2)?;
            if alignment == "right" {
                tr.set_node_attribute(0, "alignment", alignment)?;
            }
            Ok(())
        });
        sync(&mut first, &mut second);
        let (page, root) = first.page();
        assert_eq!(ids(&page, root)[1], original);
        assert_eq!(ids(&page, page.child_types(root)[1]), held);
        for writer in [&first, &second] {
            let doc = writer.doc();
            assert_eq!(doc.child(0).unwrap().text_content().unwrap(), units("First"));
            let own = doc.child(1).unwrap();
            assert_eq!(own.text_content().unwrap(), units("P?refixt!argettail"));
            let attrs = Value::Object(own.attrs().clone()).to_json();
            assert_eq!(attrs, format!(r#"{{"id":"new","label":null,"alignment":{alignment:?}}}"#));
        }
    }

    #[test]
    fn preserves_a_legacy_yjs_paragraph_after_concurrent_typing() {
        preserves_a_legacy_paragraph("left");
    }

    #[test]
    fn preserves_a_legacy_yjs_paragraph_after_concurrent_typing_and_changing_alignment() {
        preserves_a_legacy_paragraph("right");
    }

    /// `keeps concurrent typing in a legacy link after …`
    fn keeps_typing_in_a_legacy_link(splits: bool, expected: [&str; 2]) {
        let marks = MARKS.replace(
            r#""title": {"default": null}"#,
            r#""title": {"default": null}, "target": {"default": "_self"}"#,
        );
        let updated = schema_of(NODES, &marks);
        let href = "https://example.com";
        let link = mark(*BASIC, "link", &format!("{{\"href\":{href:?}}}"));
        let line = node(*BASIC, "paragraph", "", text(*BASIC, "target", &[link]));
        let state = page_of(&doc(vec![line]), |page, root| {
            if splits {
                let own = page.child_types(page.child_types(root)[0])[0];
                let link =
                    format!(r#"{{"link":{{"href":{href:?},"target":"_self","title":null}}}}"#);
                let link = Value::parse(&link).unwrap().as_object().unwrap().as_ref().clone();
                page.text_format(own, 3, 3, link).unwrap();
                assert_eq!(page.delta(own).len(), 2);
            }
        });
        let mut first = Writer::open(3, updated, Some(&state), false);
        let mut second = Writer::open(4, updated, Some(&state), false);
        let (page, root) = first.page();
        let original = (ids(&page, root), ids(&page, page.child_types(root)[0]));
        if splits {
            assert_eq!(first.doc().child(0).unwrap().child_count(), 1);
            first.dispatch(|tr| tr.split(1, 1, None));
        } else {
            let line = |own: &str| node(updated, "paragraph", "", text(updated, own, &[]));
            let content = Fragment::from_nodes(vec![line("First"), line("Prefix")]);
            first.dispatch(|tr| tr.replace(1, 1, &Slice::new(content, 1, 1)));
        }
        second.insert_text("!", 2);
        sync(&mut first, &mut second);
        let (page, root) = first.page();
        assert_eq!(ids(&page, root)[1], original.0[0]);
        assert_eq!(ids(&page, page.child_types(root)[1]), original.1);
        for writer in [&first, &second] {
            let doc = writer.doc();
            for (own, wanted) in doc.children().zip(expected) {
                assert_eq!(own.text_content().unwrap(), units(wanted));
            }
            let last = doc.child(1).unwrap().last_child().unwrap();
            let attrs = Value::Object(last.marks()[0].attrs().clone()).to_json();
            assert_eq!(attrs, format!(r#"{{"href":{href:?},"title":null,"target":"_self"}}"#));
        }
    }

    #[test]
    fn keeps_concurrent_typing_in_a_legacy_link_after_a_paste() {
        keeps_typing_in_a_legacy_link(false, ["First", "Prefixt!arget"]);
    }

    #[test]
    fn keeps_concurrent_typing_in_a_legacy_link_after_a_split_with_two_stored_link_runs() {
        keeps_typing_in_a_legacy_link(true, ["", "t!arget"]);
    }

    #[test]
    fn keeps_concurrent_typing_after_splitting_text_with_an_older_mark() {
        let marks = r#""comment": {"attrs": {"id": {"default": null}, "label": {"default": null}}, "excludes": ""}"#;
        let updated = schema_of(NODES, marks);
        let keep = mark(*BASIC, "comment", r#"{"id":"keep"}"#);
        let line = node(*BASIC, "paragraph", "", text(*BASIC, "target", &[keep]));
        let state = page_of(&doc(vec![line]), |_, _| {});
        let mut first = Writer::open(3, updated, Some(&state), false);
        let mut second = Writer::open(4, updated, Some(&state), false);
        first.dispatch(|tr| tr.split(1, 1, None));
        second.insert_text("!", 2);
        sync(&mut first, &mut second);
        let keep = mark(updated, "comment", r#"{"id":"keep"}"#);
        let line = |own: &str| {
            node(updated, "paragraph", "", text(updated, own, std::slice::from_ref(&keep)))
        };
        let expected = doc(vec![line(""), line("t!arget")]);
        assert_eq!(first.doc(), expected);
        assert_eq!(second.doc(), expected);
    }
}

fn units(own: &str) -> Vec<u16> {
    own.encode_utf16().collect()
}

mod nested_selection {
    use super::*;

    fn with_nested_move(nested: bool, selected: usize, offset: i64) {
        let (mut writer, mut reader) = (Writer::new(1), Writer::new(2));
        let lines = vec![p("First nested paragraph"), p("Second nested paragraph")];
        let size = lines[0].node_size();
        let inner = quote(lines);
        let outer = if nested { quote(vec![inner]) } else { inner };
        writer.replace_all(vec![p("Before"), outer, p("After")]);
        sync(&mut writer, &mut reader);
        let start = reader.doc().child(0).unwrap().node_size() + if nested { 2 } else { 1 };
        let at = start + selected as i64 * size + 1 + offset;
        reader.select(at, at);
        writer.insert_text("Z", start + 2);
        sync(&mut writer, &mut reader);
        let before = reader.selection().head_pos().clone();
        let own = writer.doc().child(1).unwrap().clone();
        let own = if nested { own.child(0).unwrap().clone() } else { own };
        let moved = own.child(1).unwrap().clone();
        let from = start + own.child(0).unwrap().node_size();
        writer.dispatch(|tr| {
            tr.delete(from, from + moved.node_size())?;
            tr.insert(start, moved)
        });
        sync(&mut writer, &mut reader);
        assert_eq!(reader.doc(), writer.doc());
        let after = reader.selection().head_pos().clone();
        assert_eq!(after.parent().text_content().unwrap(), before.parent().text_content().unwrap());
        assert_eq!(after.parent_offset(), before.parent_offset());
    }

    #[test]
    fn cursor_follows_moved_nested_paragraph() {
        with_nested_move(false, 1, 3);
    }

    #[test]
    fn cursor_stays_in_nested_sibling_after_move() {
        with_nested_move(false, 0, 3);
    }

    #[test]
    fn cursor_follows_deeply_nested_paragraph() {
        with_nested_move(true, 1, 3);
    }

    #[test]
    fn cursor_at_nested_paragraph_start_follows_move() {
        with_nested_move(false, 1, 0);
    }

    #[test]
    fn deleted_nested_paragraph_does_not_match_sibling_index() {
        let lines = ["First", "Second", "Third"].map(p);
        let old = doc(vec![quote(lines.to_vec())]);
        let new = doc(vec![quote(vec![lines[0].clone(), lines[2].clone()])]);
        let at = lines[0].node_size() + 4;
        assert_eq!(super::super::place::moved_place(&old, &new, at).unwrap(), None);
    }
}

mod undo_selection {
    use super::*;

    static LISTS: LazyLock<Schema> = LazyLock::new(|| {
        let lists = r#", "bullet_list": {"content": "list_item+", "group": "block"},
            "list_item": {"content": "paragraph block*", "defining": true}"#;
        schema_of(&format!("{NODES}{lists}"), MARKS)
    });

    fn line(own: &str) -> Node {
        node(*LISTS, "paragraph", "", text(*LISTS, own, &[]))
    }

    fn list(own: &[&str]) -> Node {
        let items = own.iter().map(|own| node(*LISTS, "list_item", "", vec![line(own)]));
        node(*LISTS, "bullet_list", "", items.collect())
    }

    /// `edit` is given the state, as a command is.
    fn check(content: Node, at: (i64, i64), edit: impl Fn(&EditorState) -> Transaction) {
        // Opened on the document: what is undone starts with the edit.
        let mut writer = Writer::on(1, *LISTS, &content, false);
        writer.select(at.0, at.1);
        let before = (writer.doc(), writer.selection());
        let tr = edit(writer.session.state());
        writer.session.transact(tr).unwrap();
        let after = (writer.doc(), writer.selection());
        assert_ne!(before.0, after.0);
        for _ in 0..2 {
            assert!(writer.undo());
            assert_eq!((writer.doc(), writer.selection()), before);
            assert!(writer.redo());
            assert_eq!((writer.doc(), writer.selection()), after);
        }
    }

    fn command(run: Box<plume_state::Command>) -> impl Fn(&EditorState) -> Transaction {
        move |state| run(state, true).unwrap().into_transaction().unwrap()
    }

    #[test]
    fn restores_the_cursor_after_exiting_an_empty_final_bullet() {
        let own = list(&["one", "two", ""]);
        let at = own.node_size() - 3;
        let content = doc(vec![own, line("below"), line(""), line("last")]);
        check(content, (at, at), command(Box::new(plume_commands::lift_empty_block)));
    }

    #[test]
    fn restores_the_text_offset_after_lifting_a_populated_middle_bullet() {
        let own = list(&["one", "second", "three"]);
        let at = 1 + own.child(0).unwrap().node_size() + 2 + 3;
        let content = doc(vec![own, line("below"), line(""), line("last")]);
        let item = LISTS.node_type("list_item").unwrap();
        check(
            content,
            (at, at),
            command(Box::new(move |state, run| {
                plume_commands::lift_list_item(state, run, &[item])
            })),
        );
    }

    #[test]
    fn restores_a_backward_selection_deleted_through_the_document_end() {
        let content = doc(vec![line("start"), line("middle"), line("last paragraph")]);
        let end = content.content().size() - 1;
        check(content, (end, 3), |state| {
            let mut tr = state.tr();
            tr.delete_selection().unwrap();
            tr
        });
    }
}

mod incremental_sync {
    use super::*;

    /// The replacement each change from elsewhere was, seen in the first difference of the documents: their
    /// blocks are the same nodes but for what was replaced.
    fn replaced(before: &Node, after: &Node) -> (i64, i64) {
        let (start, end, _) = before.content().change_to(after.content()).unwrap();
        (before.content().offset_of(start).unwrap(), before.content().offset_of(end).unwrap())
    }

    fn views() -> (Writer, Writer, Node) {
        let (mut writer, mut reader) = (Writer::new(1), Writer::new(2));
        writer.replace_all(vec![heading(1, "title"), p("one"), p("two"), p("three"), p("tail")]);
        sync(&mut writer, &mut reader);
        let before = reader.doc();
        (writer, reader, before)
    }

    fn starts(doc: &Node) -> Vec<i64> {
        (0..=doc.child_count()).map(|index| doc.content().offset_of(index).unwrap()).collect()
    }

    #[test]
    fn remote_typing_after_local_edit_preserves_middle_highlight() {
        let (mut writer, mut reader, _) = views();
        reader.insert_text("LOCAL ", 1);
        sync(&mut writer, &mut reader);
        let before = reader.doc();
        let end = writer.doc().content().size() - 1;
        writer.insert_text("!", end);
        sync(&mut writer, &mut reader);
        assert!(reader.doc().child(0).unwrap().ptr_eq(before.child(0).unwrap()));
        let at = starts(&before);
        assert_eq!(replaced(&before, &reader.doc()), (at[4], at[5]));
        assert_eq!(reader.doc(), writer.doc());
    }

    #[test]
    fn remote_typing_preserves_untouched_highlights() {
        let (mut writer, mut reader, before) = views();
        let at = starts(&before);
        writer.insert_text("!", at[2] + 2);
        sync(&mut writer, &mut reader);
        assert_eq!(replaced(&before, &reader.doc()), (at[2], at[3]));
    }

    #[test]
    fn remote_attributes_preserve_other_highlights() {
        let (mut writer, mut reader, before) = views();
        writer.dispatch(|tr| tr.set_node_attribute(0, "level", 2));
        sync(&mut writer, &mut reader);
        assert_eq!(replaced(&before, &reader.doc()), (0, starts(&before)[1]));
        assert_eq!(reader.doc(), writer.doc());
    }

    #[test]
    fn remote_block_insertion_preserves_highlights() {
        let (mut writer, mut reader, before) = views();
        let start = starts(&before)[1];
        writer.dispatch(|tr| tr.insert(start, p("inserted")));
        sync(&mut writer, &mut reader);
        assert_eq!(replaced(&before, &reader.doc()), (start, start));
    }

    #[test]
    fn remote_block_deletion_preserves_highlights() {
        let (mut writer, mut reader, before) = views();
        let at = starts(&before);
        writer.dispatch(|tr| tr.delete(at[2], at[3]));
        sync(&mut writer, &mut reader);
        assert_eq!(replaced(&before, &reader.doc()), (at[2], at[3]));
    }

    #[test]
    fn remote_edits_replace_one_changed_span() {
        let (_, mut reader, before) = views();
        reader.raw(|page, root| {
            for (index, own) in [(1, "!"), (3, "?")] {
                let line = page.child_types(root)[index];
                let line = page.child_types(line)[0];
                insert_in(page, line, 1, own)?;
            }
            Ok(())
        });
        let at = starts(&before);
        assert_eq!(replaced(&before, &reader.doc()), (at[1], at[4]));
        assert_eq!(reader.doc().text_content().unwrap(), units("titleo!netwot?hreetail"));
    }

    #[test]
    fn remote_undo_preserves_untouched_highlights() {
        let (mut writer, _, _) = views();
        let mut other = Writer::open(3, *BASIC, Some(&writer.state()), false);
        let mut reader = Writer::open(4, *BASIC, Some(&writer.state()), false);
        let before = reader.doc();
        other.insert_text("!", starts(&before)[1] + 2);
        sync(&mut other, &mut reader);
        assert!(other.undo());
        sync(&mut other, &mut reader);
        assert_eq!(reader.doc(), before);
        for index in [0, 2, 3, 4] {
            assert!(reader.doc().child(index).unwrap().ptr_eq(before.child(index).unwrap()));
        }
    }

    #[test]
    fn remote_block_move_preserves_outside_highlights() {
        let (mut writer, mut reader, before) = views();
        let at = starts(&before);
        let moved = writer.doc().child(1).unwrap().clone();
        writer.dispatch(|tr| {
            tr.delete(at[1], at[2])?;
            tr.insert(at[4] - moved.node_size(), moved)
        });
        sync(&mut writer, &mut reader);
        assert_eq!(replaced(&before, &reader.doc()), (at[1], at[4]));
    }

    #[test]
    fn empty_remote_fragment_keeps_valid_document() {
        let (_, mut reader, _) = views();
        reader.raw(|page, root| page.list_delete(root, 0, page.len(root)));
        assert_eq!(shown(&reader.doc()), "doc(paragraph)");
        assert_eq!(reader.selection().head(), 1);
    }

    fn replaced_in(content: &Node, with: Fragment) -> Transaction {
        let state = EditorState::create(&StateConfig {
            doc: Some(content.clone()),
            ..StateConfig::default()
        });
        let mut tr = state.unwrap().tr();
        replace_changed_children(&mut tr, &with).unwrap();
        tr
    }

    #[test]
    fn unchanged_projection_does_not_replace_content() {
        let content = doc(vec![p("")]);
        assert!(replaced_in(&content, content.content().clone()).steps.is_empty());
    }

    #[test]
    fn schema_fitting_falls_back_to_full_replacement() {
        let nodes =
            NODES.replacen(r#""content": "block+"}"#, r#""content": "heading paragraph+"}"#, 1);
        let strict = schema_of(&nodes, MARKS);
        let line = |name: &str, own: &str| node(strict, name, "", text(strict, own, &[]));
        let own =
            vec![line("heading", "title"), line("paragraph", "one"), line("paragraph", "two")];
        let content = doc(own.clone());
        let next = Fragment::from_nodes(own[1..].to_vec());
        let mut whole = plume_transform::Transform::new(content.clone());
        whole.replace(0, content.content().size(), &Slice::new(next.clone(), 0, 0)).unwrap();
        let tr = replaced_in(&content, next);
        assert_eq!(tr.doc, whole.doc);
        let [Step::Replace(step)] = &tr.steps[..] else { panic!("not one replacement") };
        assert_eq!(step.to, content.content().size());
    }
}

mod cache {
    use super::*;

    fn views() -> (Writer, Writer, Node) {
        let (mut writer, mut reader) = (Writer::new(1), Writer::new(2));
        let quoted = quote(vec![p("first"), p("second"), p("inner tail")]);
        writer.replace_all(vec![heading(1, "title"), p("hello"), quoted, p("tail")]);
        sync(&mut writer, &mut reader);
        let before = reader.doc();
        (writer, reader, before)
    }

    fn reused(before: &Node, after: &Node, pairs: &[(usize, usize)]) {
        for (old, new) in pairs {
            assert!(before.child(*old).unwrap().ptr_eq(after.child(*new).unwrap()), "{old} {new}");
        }
    }

    #[test]
    fn remote_typing_reuses_untouched_nodes() {
        let (mut writer, mut reader, before) = views();
        let pos = before.child(0).unwrap().node_size() + 2;
        reader.select(pos + 2, pos + 2);
        writer.insert_text("!", pos);
        sync(&mut writer, &mut reader);
        assert_eq!(reader.selection().head(), pos + 3);
        reused(&before, &reader.doc(), &[(0, 0), (2, 2), (3, 3)]);
        assert_eq!(writer.doc(), reader.doc());
    }

    #[test]
    fn remote_attributes_reuse_untouched_nodes() {
        let (mut writer, mut reader, before) = views();
        writer.dispatch(|tr| tr.set_node_attribute(0, "level", 2));
        sync(&mut writer, &mut reader);
        assert_eq!(reader.doc().child(0).unwrap().attr("level").as_int(), Some(2));
        reused(&before, &reader.doc(), &[(1, 1), (2, 2), (3, 3)]);
    }

    #[test]
    fn nested_remote_edit_reuses_sibling_branches() {
        let (mut writer, mut reader, before) = views();
        let start = before.content().offset_of(2).unwrap();
        writer.insert_text("!", start + 3);
        sync(&mut writer, &mut reader);
        let (old, new) = (before.child(2).unwrap(), reader.doc().child(2).unwrap().clone());
        assert!(!old.child(0).unwrap().ptr_eq(new.child(0).unwrap()));
        reused(old, &new, &[(1, 1), (2, 2)]);
        reused(&before, &reader.doc(), &[(0, 0), (1, 1), (3, 3)]);
    }

    #[test]
    fn remote_block_move_reuses_untouched_nodes() {
        let (mut writer, mut reader, before) = views();
        let block = writer.doc().child(3).unwrap().clone();
        let start = writer.doc().content().size() - block.node_size();
        writer.dispatch(|tr| {
            tr.delete(start, start + block.node_size())?;
            tr.insert(0, block)
        });
        sync(&mut writer, &mut reader);
        reused(&before, &reader.doc(), &[(2, 3)]);
        let after_move = reader.doc();
        let own = after_move.child(3).unwrap().clone();
        let start = after_move.content().size() - own.node_size();
        reader.dispatch(|tr| {
            tr.delete(start, start + own.node_size())?;
            tr.insert(0, own)
        });
        sync(&mut reader, &mut writer);
        let end = writer.doc().content().size() - 1;
        writer.insert_text("!", end);
        sync(&mut writer, &mut reader);
        reused(&after_move, &reader.doc(), &[(1, 2)]);
        assert_eq!(writer.doc(), reader.doc());
    }

    #[test]
    fn nested_remote_move_reuses_sibling_branches() {
        let (mut writer, mut reader, before) = views();
        let start = before.content().offset_of(2).unwrap();
        let block = before.child(2).unwrap().child(1).unwrap().clone();
        let from = start + 1 + before.child(2).unwrap().child(0).unwrap().node_size();
        let caret = before.content().size() - 2;
        reader.select(caret, caret);
        writer.dispatch(|tr| {
            tr.delete(from, from + block.node_size())?;
            tr.insert(start + 1, block)
        });
        sync(&mut writer, &mut reader);
        reused(before.child(2).unwrap(), reader.doc().child(2).unwrap(), &[(2, 2)]);
        reused(&before, &reader.doc(), &[(3, 3)]);
        assert_eq!(reader.selection().head(), caret);
    }

    fn comments(writer: &Writer) -> Vec<String> {
        let doc = writer.doc();
        let marks = doc.child(1).unwrap().child(0).unwrap().marks().clone();
        marks.iter().map(|mark| Value::Object(mark.attrs().clone()).to_json()).collect()
    }

    #[test]
    fn locally_reordered_overlapping_marks_are_rebuilt() {
        let (mut writer, mut reader, before) = views();
        let start = before.child(0).unwrap().node_size() + 1;
        let [first, second] =
            ["1", "2"].map(|id| mark(*BASIC, "comment", &format!("{{\"id\":{id}}}")));
        writer.dispatch(|tr| {
            tr.add_mark(start, start + 5, &first)?;
            tr.add_mark(start, start + 5, &second)
        });
        sync(&mut writer, &mut reader);
        let untouched = reader.doc();
        reader.dispatch(|tr| {
            tr.remove_mark(start, start + 5, plume_transform::MarkSelector::Mark(&first))?;
            tr.add_mark(start, start + 5, &first)
        });
        assert_eq!(comments(&reader), [r#"{"id":2}"#, r#"{"id":1}"#]);
        assert_eq!(comments(&writer), [r#"{"id":1}"#, r#"{"id":2}"#]);
        writer.insert_text("!", start + 5);
        sync(&mut writer, &mut reader);
        assert_eq!(comments(&reader), [r#"{"id":1}"#, r#"{"id":2}"#]);
        reused(&untouched, &reader.doc(), &[(2, 2)]);
    }

    /// `syncs overlapping comment mark changes from … to …`
    fn syncs_changes(unchanged: &str, previous: &str) {
        let (mut writer, mut reader, before) = views();
        let start = before.child(0).unwrap().node_size() + 1;
        let comment = |id: &str| mark(*BASIC, "comment", &format!("{{\"id\":{id}}}"));
        let (first, second, next) = (comment(unchanged), comment(previous), comment("{}"));
        writer.dispatch(|tr| {
            tr.add_mark(start, start + 5, &first)?;
            tr.add_mark(start, start + 5, &second)
        });
        sync(&mut writer, &mut reader);
        writer.dispatch(|tr| {
            tr.remove_mark(start, start + 5, plume_transform::MarkSelector::Mark(&second))?;
            tr.add_mark(start, start + 5, &next)
        });
        sync(&mut writer, &mut reader);
        let mut found = comments(&reader);
        found.sort();
        let mut wanted = [format!("{{\"id\":{unchanged}}}"), r#"{"id":{}}"#.to_string()];
        wanted.sort();
        assert_eq!(found, wanted);
    }

    #[test]
    fn syncs_overlapping_comment_mark_changes() {
        syncs_changes(r#"{"label":null}"#, r#"{"label":"old"}"#);
        syncs_changes("\"keep\"", r#"{"label":null}"#);
    }

    #[test]
    fn concurrent_overlapping_marks_with_cached_nodes() {
        let (mut writer, mut reader, before) = views();
        let start = before.child(0).unwrap().node_size() + 1;
        for (own, id) in [(&mut writer, "1"), (&mut reader, "2")] {
            let comment = mark(*BASIC, "comment", &format!("{{\"id\":{id}}}"));
            own.dispatch(|tr| tr.add_mark(start, start + 5, &comment));
        }
        let end = writer.doc().content().size() - 1;
        writer.insert_text("!", end);
        reader.insert_text("?", 2);
        sync(&mut writer, &mut reader);
        assert_eq!(comments(&reader).len(), 2);
    }
}

mod binding {
    use super::*;

    #[test]
    fn keeps_an_untouched_empty_editor_out_of_the_shared_document() {
        let mut own = Writer::new(1);
        own.dispatch(|tr| {
            tr.set_meta("refresh", true);
            Ok(())
        });
        assert_eq!(own.written(), 0);
        let (page, root) = own.page();
        assert!(page.is_empty(root));
    }

    #[test]
    fn converges_after_concurrent_edits_and_repeated_updates() {
        let mut first = Writer::new(1);
        first.insert_text("Hello", 1);
        let mut second = Writer::open(2, *BASIC, Some(&first.state()), false);
        first.insert_text(" Alice", 6);
        second.insert_text(" Bob", 6);
        let (one, two) = (first.state(), second.state());
        for _ in 0..2 {
            first.take(&two);
            second.take(&one);
        }
        assert_eq!(first.doc(), second.doc());
        let own = shown(&first.doc());
        assert!(own.contains("Alice") && own.contains("Bob"));
        assert_eq!(first.read(), first.doc());
    }

    #[test]
    fn undoes_and_redoes_local_edits_while_preserving_remote_edits() {
        let mut second = Writer::new(2);
        second.insert_text("Hello Bob", 1);
        let mut first = Writer::open(1, *BASIC, Some(&second.state()), false);
        first.insert_text(" Alice", 10);
        assert!(first.undo());
        assert_eq!(shown(&first.doc()), r#"doc(paragraph("Hello Bob"))"#);
        assert!(first.redo());
        assert_eq!(shown(&first.doc()), r#"doc(paragraph("Hello Bob Alice"))"#);
        second.take(&first.state());
        assert_eq!(second.doc(), first.doc());
    }
}

mod compatibility {
    use super::*;

    const SECRET: &str = r#", "secret": {"group": "block", "content": "text*"},
        "list": {"group": "block", "content": "item*"}, "item": {"content": "block*"}"#;

    static RICH: LazyLock<Schema> = LazyLock::new(|| {
        schema_of(&format!("{NODES}{SECRET}"), &format!("{MARKS}, \"secretMark\": {{}}"))
    });

    fn line(own: &str) -> Node {
        node(*RICH, "paragraph", "", text(*RICH, own, &[]))
    }

    fn hidden() -> Node {
        node(*RICH, "secret", "", text(*RICH, "Hidden", &[]))
    }

    fn secretly() -> Node {
        let own = text(*RICH, "Hidden", &[mark(*RICH, "secretMark", "")]);
        node(*RICH, "paragraph", "", own)
    }

    fn with_top(content: &str) -> Schema {
        schema_of(&NODES.replacen("block+", content, 1), MARKS)
    }

    /// `repairs shared content with … and keeps the editor editable`
    fn repairs(content: Node, schema: Schema, expected: &str) {
        let mut own = Writer::on(1, schema, &content, false);
        let end = own.doc().content().size() - 1;
        own.insert_text("!", end);
        assert!(own.session.can_edit());
        assert_eq!(shown(&own.doc()), expected);
        assert_eq!(own.read(), own.doc());
    }

    #[test]
    fn repairs_an_unknown_node() {
        repairs(doc(vec![line("Before"), hidden()]), *BASIC, r#"doc(paragraph("Before!"))"#);
    }

    #[test]
    fn repairs_an_unknown_mark() {
        repairs(doc(vec![secretly()]), *BASIC, r#"doc(paragraph("!"))"#);
    }

    #[test]
    fn repairs_a_missing_required_node() {
        let titled = with_top("heading block*");
        repairs(doc(vec![line("Body")]), titled, r#"doc(heading, paragraph("Body!"))"#);
    }

    /// `keeps shared content with … and pauses editing`
    fn keeps(content: Node, schema: Schema, expected: &str) {
        let mut own = Writer::on(1, schema, &content, true);
        let state = own.state();
        assert_eq!(shown(&own.doc()), expected);
        assert!(!own.session.can_edit());
        assert!(own.session.take_shared().unwrap().reason.is_some());
        let intent = r#"{"type":"command","name":"undo"}"#;
        assert!(!own.session.dispatch(&Value::parse(intent).unwrap()).unwrap().handled);
        assert_eq!(own.state(), state);
        assert!(own.session.take_shared().unwrap().yjs.is_empty());
    }

    fn lists() -> Schema {
        let lists = r#", "list": {"group": "block", "content": "item+"}, "item": {"content": "paragraph block*"}"#;
        schema_of(&format!("{NODES}{lists}"), MARKS)
    }

    fn listed(own: &str) -> Node {
        let items =
            vec![node(*RICH, "item", "", vec![hidden()]), node(*RICH, "item", "", vec![line(own)])];
        doc(vec![node(*RICH, "list", "", items)])
    }

    #[test]
    fn keeps_an_unknown_node() {
        keeps(doc(vec![line("Before"), hidden()]), *BASIC, r#"doc(paragraph("Before"))"#);
    }

    #[test]
    fn keeps_an_unknown_mark() {
        let expected = r#"doc(paragraph("Visible"), paragraph)"#;
        keeps(doc(vec![line("Visible"), secretly()]), *BASIC, expected);
    }

    #[test]
    fn keeps_a_missing_required_node() {
        keeps(doc(vec![line("Body")]), with_top("heading block*"), "doc(heading)");
    }

    #[test]
    fn keeps_a_list_item_with_an_unknown_node() {
        keeps(listed("Item"), lists(), r#"doc(list(item(paragraph("Item"))))"#);
    }

    /// Not as y-tiptap, which leaves it out.
    #[test]
    fn shows_an_empty_list_item_with_a_line() {
        let items = vec![node(*RICH, "item", "", vec![])];
        let mut own = Writer::on(1, lists(), &doc(vec![node(*RICH, "list", "", items)]), true);
        let state = own.state();
        assert_eq!(shown(&own.doc()), "doc(list(item(paragraph)))");
        assert!(own.session.can_edit());
        assert_eq!(own.state(), state);
        assert!(own.session.take_shared().unwrap().yjs.is_empty());
    }

    #[test]
    fn keeps_checking_nodes_that_contain_skipped_content() {
        let mut own = Writer::on(1, lists(), &listed("Item"), true);
        own.raw(|page, root| {
            let item = page.child_types(page.child_types(root)[0])[1];
            let line = page.child_types(page.child_types(item)[0])[0];
            insert_in(page, line, 4, " changed")
        });
        assert_eq!(shown(&own.doc()), r#"doc(list(item(paragraph("Item changed"))))"#);
        assert!(!own.session.can_edit());
    }

    #[test]
    fn keeps_checking_nodes_that_wrap_skipped_content() {
        let content = doc(vec![node(*RICH, "blockquote", "", vec![secretly()])]);
        let mut own = Writer::on(1, *BASIC, &content, true);
        own.raw(|page, root| {
            let line = page.create(TypeKind::XmlElement("paragraph".into()));
            page.list_insert(root, 0, vec![New::Type(line)])
        });
        assert_eq!(shown(&own.doc()), "doc(paragraph, blockquote(paragraph))");
        assert!(!own.session.can_edit());
    }

    #[test]
    fn pauses_editing_when_content_around_the_selection_becomes_invalid() {
        let mut own = Writer::on(1, *BASIC, &doc(vec![p("hello world")]), true);
        let secret = |page: &mut Doc, root: TypeId| {
            let line = page.child_types(page.child_types(root)[0])[0];
            let marks = Value::parse(r#"{"secretMark":{}}"#).unwrap();
            page.text_format(line, 0, 11, marks.as_object().unwrap().as_ref().clone())
        };
        own.raw(secret);
        assert_eq!(shown(&own.doc()), "doc(paragraph)");
        assert!(!own.session.can_edit());

        let mut own = Writer::on(1, *BASIC, &doc(vec![p("hello world")]), true);
        own.select(8, 8);
        let (mut page, root) = own.page();
        secret(&mut page, root).unwrap();
        let update = page.encode_state(None).unwrap();
        own.session.apply_updates(&[update]).unwrap();
        assert_eq!(shown(&own.doc()), "doc(paragraph)");
        assert_eq!(own.selection().head(), 1);
        assert!(!own.session.can_edit());
    }

    fn two_texts(page: &mut Doc, root: TypeId) {
        let line = page.child_types(root)[0];
        let more = page.create(TypeKind::XmlText);
        insert_in(page, more, 0, " world").unwrap();
        page.list_insert(line, 1, vec![New::Type(more)]).unwrap();
    }

    /// The page as the client that wrote its last text has it.
    fn as_its_author(content: Node, guard: bool) -> (Binding, Node, usize) {
        let state = page_of(&content, two_texts);
        let mut page = Doc::new(500);
        page.apply_update(&state).unwrap();
        // It took another when it saw its own.
        page.client_id = 500;
        page.record_updates();
        let mut own = Binding::new(page, FIELD.into(), *BASIC, guard, 0).unwrap();
        let read = own.document().unwrap();
        let updates = own.doc.take_updates().len();
        (own, read, updates)
    }

    /// Not as y-tiptap, which joins them (`write_seam`).
    #[test]
    fn never_merges_texts() {
        for content in [doc(vec![line("Hello"), hidden()]), doc(vec![p("Hello")])] {
            let (own, read, updates) = as_its_author(content, true);
            assert_eq!(shown(&read), r#"doc(paragraph("Hello world"))"#);
            assert_eq!(own.doc.len(own.doc.child_types(own.root)[0]), 2);
            assert_eq!(updates, 0);
        }
    }
}

mod update_y_fragment {
    use super::*;

    static SMALL: LazyLock<Schema> = LazyLock::new(|| {
        schema_of(
            r#""doc": {"content": "block*"},
            "paragraph": {"group": "block", "content": "text*",
                "attrs": {"id": {"default": null}, "ychange": {"default": null}}},
            "heading": {"group": "block", "content": "text*"},
            "blockquote": {"group": "block", "content": "block+"},
            "text": {}"#,
            "",
        )
    });

    fn line(name: &str, own: &str) -> Node {
        node(*SMALL, name, "", text(*SMALL, own, &[]))
    }

    fn all(children: &[Node]) -> Node {
        node(*SMALL, "doc", "", children.to_vec())
    }

    struct Page {
        own: Binding,
    }

    impl Page {
        fn new(content: &[Node]) -> Page {
            let mut own = Binding::new(Doc::new(1), FIELD.into(), *SMALL, false, 0).unwrap();
            own.doc.record_updates();
            let mut page = Page { own };
            page.update(content);
            page
        }

        fn update(&mut self, content: &[Node]) -> usize {
            self.own.doc.take_updates();
            let root = self.own.root;
            self.own
                .transact(super::super::SYNC, |own| own.update_fragment(root, &all(content)))
                .unwrap();
            self.own.doc.take_updates().len()
        }

        fn children(&self) -> Vec<TypeId> {
            self.own.doc.child_types(self.own.root)
        }

        fn read(&mut self) -> Node {
            let state = self.own.doc.encode_state(None).unwrap();
            let mut copy = Doc::new(2);
            copy.apply_update(&state).unwrap();
            Binding::new(copy, FIELD.into(), *SMALL, false, 0).unwrap().document().unwrap()
        }
    }

    fn updates(before: &[Node], after: &[Node]) {
        let mut page = Page::new(before);
        page.update(after);
        assert_eq!(page.read(), all(after));
    }

    #[test]
    fn updates_to_the_next_document() {
        let [first, second, inserted] =
            ["First", "Second", "Inserted"].map(|own| line("paragraph", own));
        let last = line("paragraph", "Last");
        let (title, other) = (line("heading", "First"), line("heading", "Second"));
        let own = |all: &[&Node]| all.iter().map(|own| (*own).clone()).collect::<Vec<_>>();
        updates(&own(&[&first]), &own(&[&inserted]));
        updates(&own(&[&first, &second]), &own(&[&inserted, &first, &second]));
        updates(&own(&[&first, &second]), &own(&[&first, &inserted, &second]));
        updates(&own(&[&first]), &own(&[&first, &inserted]));
        updates(&own(&[&first, &second]), &own(&[&second]));
        updates(&own(&[&first, &second]), &[]);
        updates(&own(&[&first]), &own(&[&title]));
        updates(&own(&[&first, &other]), &own(&[&inserted, &last]));
        updates(&own(&[&title, &second]), &own(&[&inserted, &last]));
    }

    #[test]
    fn preserves_mapped_children_when_inserting_between_them() {
        let [first, second, inserted] =
            ["First", "Second", "Inserted"].map(|own| line("paragraph", own));
        let mut page = Page::new(&[first.clone(), second.clone()]);
        let before = page.children();
        page.update(&[first.clone(), inserted, second.clone()]);
        let after = page.children();
        assert_eq!((after[0], after[2]), (before[0], before[1]));
        for (id, node) in before.iter().zip([first, second]) {
            assert!(page.own.mapping.node(*id).unwrap().ptr_eq(&node));
        }
    }

    #[test]
    fn keeps_an_unchanged_child_when_two_shared_nodes_move_past_it() {
        let [first, second, third, fourth] =
            ["First", "Second", "Third", "Fourth"].map(|own| line("paragraph", own));
        let mut page = Page::new(&[&first, &first, &second, &third, &fourth].map(Node::clone));
        let unchanged = page.children()[2];
        page.update(&[&second, &first, &first, &third, &fourth].map(Node::clone));
        assert_eq!(page.children()[0], unchanged);
    }

    #[test]
    fn groups_direct_mapped_child_updates_in_one_sync_transaction() {
        let [first, second, inserted] =
            ["First", "Second", "Inserted"].map(|own| line("paragraph", own));
        let mut page = Page::new(&[first.clone(), second.clone()]);
        let next = [first, inserted, second, line("heading", "Last")];
        assert_eq!(page.update(&next), 1);
        assert_eq!(page.read(), all(&next));
    }

    #[test]
    fn keeps_the_existing_text_type_when_its_content_becomes_empty() {
        let mut page = Page::new(&[line("paragraph", "First")]);
        let element = page.children()[0];
        let own = page.own.doc.child_types(element)[0];
        page.update(&[line("paragraph", "")]);
        assert_eq!(page.children(), [element]);
        assert_eq!(page.own.doc.child_types(element), [own]);
        assert!(page.own.doc.text(own).is_empty());
        assert!(page.own.mapping.get(own).is_none());
    }

    #[test]
    fn removes_obsolete_attributes_and_preserves_snapshot_annotations() {
        let mut page = Page::new(&[line("paragraph", "First")]);
        let element = page.children()[0];
        for (name, value) in [("id", "old"), ("obsolete", "old"), ("ychange", "existing")] {
            let value = New::Any(Any::Str(value.into()));
            page.own.doc.map_set(element, &name.into(), value).unwrap();
        }
        let next = node(*SMALL, "paragraph", r#"{"ychange":"new"}"#, text(*SMALL, "First", &[]));
        page.update(&[next]);
        let attributes = Value::Object(page.own.attributes(element).into());
        assert_eq!(attributes.to_json(), r#"{"ychange":"existing"}"#);
    }

    fn placed() -> Page {
        let nested = vec![line("paragraph", "Nested"), line("paragraph", "")];
        let nested = node(*SMALL, "blockquote", "", nested);
        Page::new(&[line("paragraph", "First"), nested, line("paragraph", "Last")])
    }

    fn there_and_back(page: &mut Page, pos: i64, gone: impl FnOnce(&mut Binding)) -> Option<i64> {
        let Binding { doc, mapping, root, .. } = &page.own;
        let relative = doc.from_editor(pos, *root, &|id| mapping.size(id)).unwrap();
        gone(&mut page.own);
        let Binding { doc, mapping, root, .. } = &mut page.own;
        doc.to_editor(&relative, *root, &|id| mapping.size(id)).unwrap()
    }

    #[test]
    fn resolves_positions_across_nested_blocks_and_empty_paragraphs() {
        let mut page = placed();
        let size = page.own.mapping.node(page.own.root).unwrap().content().size();
        for pos in 0..=size {
            assert_eq!(there_and_back(&mut page, pos, |_| {}), Some(pos));
        }
    }

    #[test]
    fn ignores_deleted_siblings_when_resolving_a_later_paragraph() {
        let mut page = Page::new(&[line("paragraph", "First"), line("paragraph", "Second")]);
        let found =
            there_and_back(&mut page, 8, |own| own.doc.list_delete(own.root, 0, 1).unwrap());
        assert_eq!(found, Some(1));
    }

    #[test]
    fn returns_null_for_a_position_from_a_different_shared_fragment() {
        let mut page = placed();
        let Binding { doc, root, .. } = &mut page.own;
        let other = doc.get_xml_fragment("other").unwrap();
        let relative = doc.relative_position(other, 0, 0).unwrap();
        assert_eq!(doc.to_editor(&relative, *root, &|_| None).unwrap(), None);
    }

    #[test]
    fn returns_null_when_a_preceding_block_has_no_prosemirror_mapping() {
        let mut page = placed();
        let first = page.children()[0];
        assert_eq!(there_and_back(&mut page, 9, |own| own.mapping.delete(first)), None);
    }
}

#[test]
fn converts_text_with_many_formatting_runs() {
    let mut page = Doc::new(1);
    let root = page.get_xml_fragment(FIELD).unwrap();
    let line = page.create(TypeKind::XmlElement("paragraph".into()));
    let own = page.create(TypeKind::XmlText);
    let strong = Value::parse(r#"{"strong":{}}"#).unwrap().as_object().unwrap().as_ref().clone();
    let run = |index: usize| {
        let marks = if index.is_multiple_of(2) { strong.clone() } else { Default::default() };
        plume_yjs::DeltaOp::Insert(Insert::Text("a".into()), Some(marks))
    };
    page.apply_delta(own, (0..150_000).map(run).collect()).unwrap();
    page.list_insert(line, 0, vec![New::Type(own)]).unwrap();
    page.list_insert(root, 0, vec![New::Type(line)]).unwrap();
    let mut binding = Binding::new(page, FIELD.into(), *BASIC, false, 0).unwrap();
    let id = binding.doc.child_types(root)[0];
    assert_eq!(binding.node_from(id).unwrap().unwrap().child_count(), 150_000);
}

/// `keeps each field's latest selection and focus in the cursor's awareness update`, and what is left when
/// the editor goes.
#[test]
fn keeps_the_latest_selection_and_focus() {
    let mut own = Writer::on(1, *BASIC, &doc(vec![p("Hello")]), false);
    let said = |own: &mut Writer| {
        let update = own.session.take_shared().unwrap().awareness;
        let update = super::base64::decode(&update[0]).unwrap();
        let mut from = plume_yjs::Decoder::new(&update);
        assert_eq!((from.var_uint().unwrap(), from.var_uint().unwrap()), (1, 1));
        from.var_uint().unwrap();
        from.json().unwrap()
    };
    let first = said(&mut own);
    let last = |state: &Value| state.get("lastSelection").get(FIELD).clone();
    assert_eq!(first.get("cursor").get("head").to_json(), last(&first).get("head").to_json());
    assert!(last(&first).get("focused").truthy());
    own.session.set_focused(false).unwrap();
    let blurred = said(&mut own);
    assert_eq!(blurred.get("cursor").to_json(), "null");
    assert_eq!(last(&blurred).get("head").to_json(), last(&first).get("head").to_json());
    assert!(!last(&blurred).get("focused").truthy());
    // Said once: the same again is nothing new.
    own.session.set_focused(false).unwrap();
    assert!(own.session.take_shared().unwrap().awareness.is_empty());
}

/// Where a mark's hash is not one of its own, the name is whole.
#[test]
fn names_of_marks() {
    let cases = [
        ("comment--AAAAAAAA", "comment"),
        ("comment--AAAA+/=A", "comment"),
        ("comment--AAAAAAA", "comment--AAAAAAA"),
        ("comment--AAAAAAAAA", "comment--AAAAAAAAA"),
        ("comment--AAAA_AAA", "comment--AAAA_AAA"),
        ("--AAAAAAAA", ""),
        ("a--AAAAAAAA--BBBBBBBB", "a--AAAAAAAA"),
        ("a\nb--AAAAAAAA", "b"),
    ];
    for (key, name) in cases {
        assert_eq!(super::convert::plain_name(&key.into()), Str::from(name), "{key}");
    }
}

#[test]
fn an_undefined_mapping_is_none() {
    let mut mapping = Mapping::default();
    let line = p("x");
    let mut page = Doc::new(1);
    let (a, b) = (page.create(TypeKind::XmlText), page.create(TypeKind::XmlText));
    mapping.set(a, Mapped::Node(line.clone()));
    assert_eq!(mapping.type_of(&line), Some(a));
    // The last type a node was mapped from is its type, and none once that one is another's.
    mapping.set(b, Mapped::Node(line.clone()));
    assert_eq!(mapping.type_of(&line), Some(b));
    mapping.set(b, Mapped::Node(p("y")));
    assert_eq!(mapping.type_of(&line), None);
}

/// As packages/plume-yjs/src/errors.test.ts: an error at the first place, the second, ... until a change is
/// through without it.
#[test]
fn an_error_in_the_middle_of_a_change_loses_nothing() {
    type Act = fn(&mut Writer) -> Result<()>;
    fn typed(writer: &mut Writer, own: &str) -> Result<()> {
        let at = writer.selection().head();
        let mut tr = writer.session.state().tr();
        tr.insert_text_at(own, at, at)?;
        writer.session.transact(tr).map(drop)
    }
    fn elsewhere(
        writer: &mut Writer,
        edit: impl FnOnce(&mut Doc, TypeId) -> Result<()>,
    ) -> Result<()> {
        let kept = PLANTED.replace((i64::MAX, true));
        let mut page = Doc::new(999);
        page.apply_update(&writer.state())?;
        let root = page.get_xml_fragment(FIELD)?;
        page.transact(|page| edit(page, root))?;
        PLANTED.set(kept);
        writer.session.apply_updates(&[page.encode_state(None)?]).map(drop)
    }
    fn last_line(page: &Doc, root: TypeId) -> TypeId {
        let line = page.child_types(root).pop().unwrap();
        page.child_types(line)[0]
    }
    let acts: [(&str, Act); 4] = [
        ("a letter", |writer| typed(writer, "M")),
        ("Return", |writer| {
            let intent = Value::object([("type", "split".into())]);
            writer.session.dispatch(&intent).map(drop)
        }),
        ("someone's change", |writer| {
            elsewhere(writer, |page, root| {
                let text = last_line(page, root);
                insert_in(page, text, 3, "T")
            })
        }),
        ("undo", |writer| {
            let intent = Value::object([("type", "command".into()), ("name", "undo".into())]);
            writer.session.dispatch(&intent).map(drop)
        }),
    ];
    let page = page_of(&doc(vec![quote(vec![p("onetwo"), p("b")]), p("end")]), |_, _| {});
    for (name, act) in acts {
        for once in [true, false] {
            for nth in 0.. {
                let mut writer = Writer::open(1, *BASIC, Some(&page), true);
                writer.select(4, 4);
                typed(&mut writer, "m").unwrap();
                PLANTED.set((nth, once));
                // A command may say so to whoever gave it.
                let done = act(&mut writer);
                let (left, _) = PLANTED.replace((i64::MAX, true));
                let what = format!("{name}, {nth}, once: {once}");
                let is_in_step = shown(&writer.doc()) == shown(&writer.read());
                if once && done.is_ok() {
                    assert!(is_in_step, "{what}: shown and written are not the same");
                }
                elsewhere(&mut writer, |page, root| {
                    let text = last_line(page, root);
                    insert_in(page, text, 0, "U")
                })
                .unwrap();
                typed(&mut writer, "N").unwrap();
                let all = String::from_utf16(&writer.read().text_content().unwrap()).unwrap();
                assert!(all.contains('N'), "{what}: {all}");
                let last = if name == "someone's change" { "UendT" } else { "Uend" };
                assert!(all.contains(last), "{what}: {all}");
                assert_eq!(shown(&writer.doc()), shown(&writer.read()), "{what}");
                if left >= 0 {
                    assert!(nth > 0, "{what}: nothing was planted");
                    break;
                }
            }
        }
    }
    assert!(!crate::take_caught().is_empty());
}

/// As packages/plume-yjs/src/errors.test.ts.
#[test]
fn a_page_that_cannot_be_read_is_locked_until_it_can_be() {
    fn last_text(page: &Doc, root: TypeId) -> TypeId {
        let line = page.child_types(root).pop().unwrap();
        page.child_types(line)[0]
    }
    let page = page_of(&doc(vec![quote(vec![p("one")]), p("end")]), |_, _| {});
    let mut writer = Writer::open(1, *BASIC, Some(&page), true);
    writer.select(3, 3);
    let mut theirs = Doc::new(999);
    theirs.apply_update(&writer.state()).unwrap();
    let root = theirs.get_xml_fragment(FIELD).unwrap();
    let text = last_text(&theirs, root);
    theirs.transact(|page| insert_in(page, text, 3, "T")).unwrap();

    PLANTED.set((0, false));
    // Telling the others of the caret fails too, and says so.
    writer.session.apply_updates(&[theirs.encode_state(None).unwrap()]).unwrap_err();
    PLANTED.set((i64::MAX, true));
    let told = writer.session.take_shared().unwrap();
    assert!(!told.editable);
    assert_eq!(told.reason.as_deref(), Some("the page could not be shown"));
    assert_eq!(told.code, Some("does-not-fit"));
    let written = shown(&writer.read());
    assert!(written.contains("endT"), "{written}");
    writer.insert_text("N", 3);
    assert_eq!(shown(&writer.read()), written);

    writer.raw(|page, root| {
        let text = last_text(page, root);
        insert_in(page, text, 0, "U")
    });
    assert!(writer.last.as_ref().unwrap().editable);
    assert_eq!(shown(&writer.doc()), shown(&writer.read()));
    assert!(shown(&writer.doc()).contains("UendT"));
}

/// Four ways of looking at each level would take minutes.
#[test]
fn a_caret_in_a_deep_quote_is_looked_for_once_in_each_block() {
    let nested = |inner: Vec<Node>| {
        (0..16).fold(quote(inner), |held, level| quote(vec![p(&format!("level {level}")), held]))
    };
    let old = doc(vec![nested(vec![p("mine"), p("other")]), p("end")]);
    let new = doc(vec![nested(vec![p("other")]), p("end")]);
    let mut at = 0;
    old.descendants(|node, pos, _, _| {
        if node.is_textblock()
            && node.text_content().is_ok_and(|own| own == crate::util::units("mine"))
        {
            at = pos + 2;
        }
        true
    });
    assert_eq!(super::place::moved_place(&old, &new, at).unwrap(), None);
}

/// As packages/plume-yjs/src/selected-blocks.test.ts.
mod selected_blocks {
    use super::*;
    use crate::block_selection::as_blocks;

    fn selected(names: &[&str]) -> Writer {
        let page = page_of(&doc(names.iter().map(|name| p(name)).collect()), |_, _| {});
        Writer::open(1, *BASIC, Some(&page), true)
    }

    fn select(writer: &mut Writer, anchor: i64, head: i64) {
        let cx = writer.session.cx();
        writer.dispatch(|tr| {
            let blocks = crate::block_selection::select_blocks(&cx, &tr.doc.clone(), anchor, head)?;
            tr.set_selection(blocks)
        });
    }

    fn ends(writer: &Writer) -> Option<(i64, i64)> {
        as_blocks(&writer.selection()).map(|own| (own.anchor, own.head))
    }

    #[test]
    fn stay_so_when_someone_types() {
        for (anchor, head) in [(3, 6), (6, 3)] {
            let mut writer = selected(&["A", "B", "C", "D"]);
            select(&mut writer, anchor, head);
            writer.raw(|page, root| {
                let line = page.child_types(root)[0];
                let text = page.child_types(line)[0];
                insert_in(page, text, 1, "!")
            });
            assert_eq!(ends(&writer), Some((anchor + 1, head + 1)));
        }
    }

    #[test]
    fn are_what_is_left_of_them_or_a_caret_where_they_were() {
        let mut writer = selected(&["A", "B", "C", "D", "E"]);
        select(&mut writer, 3, 9);
        writer.raw(|page, root| page.list_delete(root, 1, 1));
        assert_eq!(ends(&writer), Some((3, 6)));
        writer.raw(|page, root| page.list_delete(root, 2, 1));
        assert_eq!(ends(&writer), Some((3, 3)));
        writer.raw(|page, root| page.list_delete(root, 1, 1));
        let selection = writer.selection();
        assert!(selection.is_text());
        assert_eq!((selection.anchor(), selection.head()), (4, 4));
    }

    #[test]
    fn come_back_selected_with_an_undo() {
        let mut writer = selected(&["A", "B", "C", "D"]);
        select(&mut writer, 3, 6);
        writer.dispatch(|tr| tr.delete(3, 9));
        assert_eq!(ends(&writer), None);
        assert!(writer.undo());
        assert_eq!(ends(&writer), Some((3, 6)));
    }
}
