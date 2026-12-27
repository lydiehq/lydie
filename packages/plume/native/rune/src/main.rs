//! A Rune window that edits a document through the Plume engine.
//! `cargo run` opens it; `cargo run -- --snap out.png` draws it without a window.

mod doc;
mod engine;

use doc::Doc;
use rune::tok::{self, type_};
use rune::{AppSpec, Cx, El, KeyEvent, TextEdit, TextStyle, Tx, col, el, row, text, text_input};
use serde_json::{Value, json};

const ENGINE: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../dist/plume.js"));

struct App {
    doc: Doc,
    edit: TextEdit,
}

fn sample() -> Value {
    let t = |s: &str| json!({ "type": "text", "text": s });
    let m = |s: &str, mark: &str| json!({ "type": "text", "text": s, "marks": [{ "type": mark }] });
    let p = |content: Vec<Value>| json!({ "type": "paragraph", "content": content });
    let item = |kind: &str, content: Vec<Value>| json!({ "type": kind, "content": content });
    json!({ "type": "doc", "content": [
        { "type": "heading", "attrs": { "level": 1 }, "content": [t("Plume in Rune")] },
        p(vec![t("One TextEdit. Rune types into it, and the engine answers with "), m("patches", "bold"),
            t(". Try "), m("- ", "code"), t(" or "), m("# ", "code"), t(" at the start of a line.")]),
        { "type": "bulletList", "content": [
            item("listItem", vec![p(vec![t("A list item")])]),
            item("listItem", vec![p(vec![t("Another, with "), m("italic", "italic"), t(" in it")]),
                json!({ "type": "bulletList", "content": [item("listItem", vec![p(vec![t("Nested")])])] })]),
        ] },
        { "type": "orderedList", "content": [
            item("listItem", vec![p(vec![t("Numbered")])]),
            item("listItem", vec![p(vec![t("Return above renumbers this one")])]),
        ] },
        { "type": "blockquote", "content": [p(vec![t("A quote")])] },
        { "type": "codeBlock", "content": [t("session.dispatch({ type: \"split\" })\n// Return stays inside")] },
        { "type": "horizontalRule" },
        p(vec![t("The last paragraph.")]),
    ] })
}

impl App {
    fn new() -> Self {
        let (doc, edit) = Doc::open(ENGINE, sample());
        Self { doc, edit }
    }

    fn command(&mut self, name: &str, args: Value) {
        let App { doc, edit } = self;
        doc.command(name, args, edit);
    }
}

fn button(key: &'static str, label: &'static str, active: bool, press: fn(&mut App)) -> El {
    let t = tok::theme(false);
    el().key(key).role("button").label(label).h(28.0).px(10.0).radius(6.0).center()
        .fill(if active { tok::accent(0, false) } else { t.card })
        .on_press(press)
        .child(text(label).font(type_::BODY).color(t.text))
}

fn view(s: &App, _: &mut Cx<App>) -> El {
    let t = tok::theme(false);
    let format = &s.doc.format;
    let mark = |name: &str| format.marks.iter().any(|mark| mark == name);
    let within = |name: &str| format.containers.iter().any(|container| container == name);
    let heading = |level: u64| {
        format.block.as_ref().is_some_and(|block| block.node == "heading" && block.attrs["level"] == level)
    };
    let bar = row().key("toolbar").gap(6.0).px(16.0).h(44.0).center_y()
        .child(button("bold", "B", mark("bold"), |s| s.command("bold", Value::Null)))
        .child(button("italic", "I", mark("italic"), |s| s.command("italic", Value::Null)))
        .child(button("strike", "S", mark("strike"), |s| s.command("strike", Value::Null)))
        .child(button("h1", "H1", heading(1), |s| s.command("heading", json!({ "level": 1 }))))
        .child(button("h2", "H2", heading(2), |s| s.command("heading", json!({ "level": 2 }))))
        .child(button("bullets", "Bullets", within("bulletList"), |s| s.command("bulletList", Value::Null)))
        .child(button("numbers", "Numbers", within("orderedList"), |s| s.command("orderedList", Value::Null)))
        .child(button("quote", "Quote", within("blockquote"), |s| s.command("blockquote", Value::Null)))
        .child(button("undo", "Undo", false, |s| s.command("undo", Value::Null)))
        .child(button("redo", "Redo", false, |s| s.command("redo", Value::Null)))
        .child(button("remote", "Remote", false, |s| {
            let App { doc, edit } = s;
            doc.remote(" Someone else typed this.", edit);
        }));
    let status = text(format!(
        "rev {} · {} blocks · {} edits, {} without a patch · last dispatch {:.2} ms · slowest {:.2} ms",
        s.doc.engine.rev, s.doc.blocks.len(), s.doc.edits, s.doc.quiet_edits,
        s.doc.engine.last_ms, s.doc.engine.slowest_ms,
    )).font(TextStyle::new(11.0, 400.0)).color(t.text_secondary);
    let editor = text_input(&s.edit, TextStyle::new(15.0, 400.0))
        .key("editor").label("Document").w_full().grow(1.0).color(t.text)
        .return_inserts_newline(true)
        .on_edit(|s: &mut App| &mut s.edit)
        .on_input_key(|s: &mut App, event: &KeyEvent, _: &mut Tx| {
            let App { doc, edit } = s;
            doc.on_key(event, edit)
        })
        .on_input_change(|s: &mut App, _: &mut Tx| {
            let App { doc, edit } = s;
            doc.on_change(edit);
        })
        .on_input_selection(|s: &mut App, _: &mut Tx| s.doc.on_selection(&s.edit));
    col().w_full().h_full().fill(t.bg)
        .child(bar)
        .child(row().px(16.0).child(status))
        .child(col().w_full().grow(1.0).padding(16.0).child(editor))
}

fn main() {
    rune::run(AppSpec::new("Plume", (760.0, 640.0), App::new, view));
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Ime, Key, Mods, Runtime};

    struct Harness(Runtime<App>);

    impl Harness {
        fn new() -> Self {
            let mut rt = Runtime::new(App::new(), view, (760.0, 640.0), Env::new(false, 1.0));
            rt.frame(0.0);
            let (x, y) = rt.find("editor").expect("the editor");
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.0);
            Self(rt)
        }

        fn key(&mut self, key: Key, mods: Mods) {
            self.0.key(KeyEvent { key, mods });
            self.0.frame(1.0 / 60.0);
        }

        fn press(&mut self, text: &str) {
            for character in text.chars() {
                let key = if character == '\n' { Key::Enter } else { Key::Text(character.to_string()) };
                self.key(key, Mods::default());
            }
        }

        /// Puts the caret at the end of a block, the way a click there would.
        fn caret_at_end(&mut self, block: usize) {
            self.0.update(|s, _| {
                s.edit.set_caret(s.doc.end_of(block));
                s.doc.on_selection(&s.edit);
            });
            self.0.frame(0.0);
        }

        fn texts(&self) -> Vec<String> {
            self.0.state.doc.blocks.iter().map(|block| block.text.clone()).collect()
        }

        fn containers(&self, block: usize) -> Vec<String> {
            self.0.state.doc.blocks[block].containers.iter().map(|c| c.kind.clone()).collect()
        }

        fn in_step(&mut self) {
            let mut problem = None;
            self.0.update(|s, _| problem = s.doc.mismatch(&s.edit));
            assert_eq!(problem, None);
        }
    }

    #[test]
    fn typing_return_rules_and_backspace_go_through_the_engine() {
        let mut h = Harness::new();
        h.caret_at_end(1);
        h.press(" Hello");
        assert!(h.texts()[1].ends_with("line. Hello"));
        assert_eq!(h.0.state.doc.quiet_edits, 6, "plain typing needs no patch");
        h.in_step();

        let count = h.texts().len();
        h.press("\n- ");
        assert_eq!(h.containers(2), ["bulletList", "listItem"]);
        assert_eq!(h.texts()[2], "");
        h.in_step();

        h.press("one\ntwo **bold**");
        assert_eq!(h.texts()[3], "two bold");
        assert_eq!(h.0.state.doc.blocks[3].runs.len(), 1);
        h.in_step();

        h.press("\n\n## Head");
        assert_eq!(h.0.state.doc.blocks[4].node, "heading");
        assert_eq!(h.texts()[4], "Head");
        h.in_step();

        h.press("\nx");
        h.key(Key::Backspace, Mods::default());
        h.key(Key::Backspace, Mods::default());
        assert_eq!(h.texts()[4], "Head");
        assert_eq!(h.texts().len(), count + 3);
        h.in_step();
    }

    #[test]
    fn shortcuts_an_input_method_and_a_remote_change() {
        let mut h = Harness::new();
        h.caret_at_end(10);
        h.key(Key::Command('b'), Mods { cmd: true, ..Mods::default() });
        h.press("B");
        h.key(Key::Command('b'), Mods { cmd: true, ..Mods::default() });
        h.press("n");
        let last = h.0.state.doc.blocks[10].clone();
        assert_eq!(last.text, "The last paragraph.Bn");
        assert_eq!((last.runs[0].from, last.runs[0].to), (19, 20));
        h.in_step();

        h.0.ime(Ime::Preedit("にほ".into(), None, Vec::new()));
        h.0.frame(0.0);
        h.0.ime(Ime::Commit("日本".into()));
        h.0.frame(0.0);
        assert_eq!(h.texts()[10], "The last paragraph.Bn日本");
        h.in_step();

        h.caret_at_end(0);
        let caret = h.0.state.edit.focus;
        h.0.update(|s, _| {
            let App { doc, edit } = s;
            doc.remote(" Someone else typed this.", edit);
        });
        h.0.frame(0.0);
        assert_eq!(h.0.state.edit.focus, caret, "the caret stays where it was");
        assert!(h.texts()[10].ends_with("Someone else typed this."));
        h.in_step();

        h.key(Key::Command('z'), Mods { cmd: true, ..Mods::default() });
        h.in_step();
    }
}
