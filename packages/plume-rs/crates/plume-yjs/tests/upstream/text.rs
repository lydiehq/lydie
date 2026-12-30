use plume_yjs::{DeltaOp, Doc, Insert, TypeId, TypeKind};

use crate::common::*;

const BOLD: &str = r#"{"bold":true}"#;

fn format(doc: &mut Doc, id: TypeId, index: u64, len: u64, own: &str) {
    doc.text_format(id, index, len, attributes(own)).unwrap();
}

fn cut(doc: &mut Doc, id: TypeId, index: u64, len: u64) {
    doc.text_delete(id, index, len).unwrap();
}

fn plain(doc: &Doc, id: TypeId) -> String {
    String::from_utf16_lossy(&doc.text(id))
}

/// How many structs one client's document has.
fn structs(doc: &Doc) -> u8 {
    let state = doc.encode_state(None).unwrap();
    assert_eq!(state[0], 1);
    state[1]
}

fn replay(name: &str) -> (Doc, TypeId, String) {
    let mut doc = Doc::default();
    let text = doc.get_text("text").unwrap();
    let mut want = String::new();
    for step in fixture(name).as_array().unwrap() {
        let [kind, own] = step.as_array().unwrap() else { panic!("a step") };
        if kind.as_str().unwrap().is("apply") {
            doc.apply_delta(text, ops(own)).unwrap();
        } else {
            want = own.to_json();
        }
    }
    (doc, text, want)
}

#[test]
fn delta_bug() {
    let (doc, text, want) = replay("deltaBug");
    assert_eq!(even(&delta(&doc, text)), even(&want));
}

#[test]
fn delta_bug_2() {
    let (doc, text, want) = replay("deltaBug2");
    let delta = parse(&delta(&doc, text));
    assert_eq!(even(&delta.as_array().unwrap()[41].to_json()), even(&want));
}

#[test]
fn delta_after_concurrent_formatting() {
    let mut world = init(2);
    world.at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "abcde", "");
    });
    world.flush_all();
    for (user, index, len) in [(0, 0, 3), (1, 2, 2)] {
        world.at(user, |doc| {
            let text = text(doc);
            format(doc, text, index, len, BOLD);
        });
    }
    world.flush_all();
    world.compare();
}

#[test]
fn basic_insert_and_delete() {
    let mut world = init(2);
    world.at(0, |doc| {
        let text = text(doc);
        cut(doc, text, 0, 0);
        insert(doc, text, 0, "abc", "");
        assert_eq!(plain(doc, text), "abc");
        cut(doc, text, 0, 1);
        assert_eq!(plain(doc, text), "bc");
        cut(doc, text, 1, 1);
        assert_eq!(plain(doc, text), "b");
        let run = doc.transact(|doc| {
            insert(doc, text, 0, "1", "");
            cut(doc, text, 0, 1);
            Ok(())
        });
        run.unwrap();
        assert_eq!(plain(doc, text), "b");
    });
    world.compare();
}

#[test]
fn basic_format() {
    let mut world = init(2);
    world.at(0, |doc| {
        let text = text(doc);
        let is = |doc: &Doc, want: &str| assert_eq!(delta(doc, text), want);
        insert(doc, text, 0, "abc", BOLD);
        is(doc, r#"[{"insert":"abc","attributes":{"bold":true}}]"#);
        cut(doc, text, 0, 1);
        is(doc, r#"[{"insert":"bc","attributes":{"bold":true}}]"#);
        cut(doc, text, 1, 1);
        is(doc, r#"[{"insert":"b","attributes":{"bold":true}}]"#);
        insert(doc, text, 0, "z", BOLD);
        is(doc, r#"[{"insert":"zb","attributes":{"bold":true}}]"#);
        insert(doc, text, 0, "y", "");
        is(doc, r#"[{"insert":"y"},{"insert":"zb","attributes":{"bold":true}}]"#);
        format(doc, text, 0, 2, r#"{"bold":null}"#);
        is(doc, r#"[{"insert":"yz"},{"insert":"b","attributes":{"bold":true}}]"#);
    });
    world.compare();
}

#[test]
fn falsy_formats() {
    let mut world = init(2);
    world.at(0, |doc| {
        let text = text(doc);
        let own = |text: &str, falsy: bool| {
            format!(r#"{{"insert":"{text}","attributes":{{"falsy":{falsy}}}}}"#)
        };
        let is = |doc: &Doc, want: &[String]| {
            assert_eq!(delta(doc, text), format!("[{}]", want.join(",")));
        };
        insert(doc, text, 0, "abcde", r#"{"falsy":false}"#);
        is(doc, &[own("abcde", false)]);
        format(doc, text, 1, 3, r#"{"falsy":true}"#);
        is(doc, &[own("a", false), own("bcd", true), own("e", false)]);
        format(doc, text, 2, 1, r#"{"falsy":false}"#);
        let parts = [("a", false), ("b", true), ("c", false), ("d", true), ("e", false)];
        is(doc, &parts.map(|(text, falsy)| own(text, falsy)));
    });
    world.compare();
}

#[test]
fn multiline_format() {
    let mut doc = Doc::default();
    let text = doc.get_text("test").unwrap();
    insert(&mut doc, text, 0, "Test\nMulti-line\nFormatting", "");
    let bold = |len: u64| format!(r#"{{"retain":{len},"attributes":{{"bold":true}}}}"#);
    let line = r#"{"retain":1}"#;
    apply(&mut doc, text, &format!("[{},{line},{},{line},{}]", bold(4), bold(10), bold(10)));
    let bold = |text: &str| format!(r#"{{"insert":"{text}","attributes":{{"bold":true}}}}"#);
    let line = r#"{"insert":"\n"}"#;
    let want =
        format!("[{},{line},{},{line},{}]", bold("Test"), bold("Multi-line"), bold("Formatting"));
    assert_eq!(delta(&doc, text), want);
}

const TITLE: &str = r#"{"insert":"\n","attributes":{"title":true}}"#;

#[test]
fn not_merge_empty_lines_format() {
    let mut doc = Doc::default();
    let text = doc.get_text("test").unwrap();
    let own = format!(r#"[{{"insert":"Text"}},{TITLE},{{"insert":"\nText"}},{TITLE}]"#);
    apply(&mut doc, text, &own);
    assert_eq!(delta(&doc, text), own);
}

#[test]
fn preserve_attributes_through_delete() {
    let mut doc = Doc::default();
    let text = doc.get_text("test").unwrap();
    apply(&mut doc, text, &format!(r#"[{{"insert":"Text"}},{TITLE},{{"insert":"\n"}}]"#));
    let title = r#"[{"retain":4},{"delete":1},{"retain":1,"attributes":{"title":true}}]"#;
    apply(&mut doc, text, title);
    assert_eq!(delta(&doc, text), format!(r#"[{{"insert":"Text"}},{TITLE}]"#));
}

#[test]
fn get_delta_with_embeds() {
    init(1).at(0, |doc| {
        let text = text(doc);
        let own = r#"[{"insert":{"linebreak":"s"}}]"#;
        apply(doc, text, own);
        assert_eq!(delta(doc, text), own);
    });
}

#[test]
fn types_as_embed() {
    let mut world = init(2);
    let want = r#"[{"insert":{"key":"val"}}]"#;
    world.at(0, |doc| {
        let text = text(doc);
        let map = doc.create(TypeKind::Map);
        set(doc, map, "key", r#""val""#);
        doc.apply_delta(text, vec![DeltaOp::Insert(Insert::Type(map), None)]).unwrap();
        assert_eq!(delta(doc, text), want);
    });
    world.flush_all();
    world.at(1, |doc| {
        let text = text(doc);
        assert_eq!(delta(doc, text), want);
    });
}

#[test]
fn to_json() {
    init(1).at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "abc", BOLD);
        assert_eq!(json(doc, text).to_json(), r#""abc""#);
    });
}

fn with_image(own: Option<&str>, shown: &str) {
    init(1).at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "ab", BOLD);
        let image = Insert::Embed(parse(r#"{"image":"imageSrc.png"}"#));
        doc.text_insert(text, 1, image, own.map(attributes)).unwrap();
        let bold = r#""attributes":{"bold":true}"#;
        let image = r#""insert":{"image":"imageSrc.png"}"#;
        let want =
            format!(r#"[{{"insert":"a",{bold}}},{{{image}{shown}}},{{"insert":"b",{bold}}}]"#);
        assert_eq!(delta(doc, text), want);
    });
}

#[test]
fn to_delta_embed_attributes() {
    with_image(Some(r#"{"width":100}"#), r#","attributes":{"width":100}"#);
}

#[test]
fn to_delta_embed_no_attributes() {
    with_image(None, "");
}

#[test]
fn formatting_removed() {
    init(1).at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "ab", BOLD);
        cut(doc, text, 0, 2);
        assert_eq!(structs(doc), 1);
    });
}

#[test]
fn formatting_removed_in_mid_text() {
    init(1).at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "1234", "");
        insert(doc, text, 2, "ab", BOLD);
        cut(doc, text, 2, 2);
        assert_eq!(structs(doc), 3);
    });
}

#[test]
fn formatting_delta_unnecessary_attribute_change() {
    let mut world = init(2);
    world.at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "\n", r#"{"PARAGRAPH_STYLES":"normal","LIST_STYLES":"bullet"}"#);
        insert(doc, text, 1, "abc", r#"{"PARAGRAPH_STYLES":"normal"}"#);
    });
    world.flush_all();
    world.at(1, |doc| {
        let text = text(doc);
        format(doc, text, 0, 1, r#"{"LIST_STYLES":"number"}"#);
    });
    world.flush_all();
    world.at(0, |doc| {
        let text = text(doc);
        let normal = r#""PARAGRAPH_STYLES":"normal""#;
        let line = format!(r#"{{"insert":"\n","attributes":{{"LIST_STYLES":"number",{normal}}}}}"#);
        let want = format!(r#"[{line},{{"insert":"abc","attributes":{{{normal}}}}}]"#);
        assert_eq!(even(&delta(doc, text)), even(&want));
    });
    world.compare();
}

#[test]
fn insert_and_delete_at_random_positions() {
    let mut world = init(1);
    let mut random = Random::new(11);
    world.at(0, |doc| {
        let text = text(doc);
        let mut want = random.word(5000, 5000);
        insert(doc, text, 0, &want, "");
        for _ in 0..10_000 {
            let at = random.int(0, want.len() as u64);
            if random.bool() {
                let word = random.word(0, 5);
                insert(doc, text, at, &word, "");
                want.insert_str(at as usize, &word);
            } else {
                let len = random.int(0, 3.min(want.len() as u64 - at));
                cut(doc, text, at, len);
                want.drain(at as usize..(at + len) as usize);
            }
        }
        assert_eq!(plain(doc, text), want);
    });
}

#[test]
fn append_chars() {
    init(1).at(0, |doc| {
        let text = text(doc);
        for _ in 0..10_000 {
            insert(doc, text, doc.text_len(text), "a", "");
        }
        assert_eq!(doc.text_len(text), 10_000);
    });
}

#[test]
fn large_fragmented_document() {
    let mut one = Doc::default();
    let text = one.get_text("txt").unwrap();
    let run = one.transact(|doc| {
        (0..100_000).for_each(|_| insert(doc, text, 0, "0", ""));
        Ok(())
    });
    run.unwrap();
    let mut two = Doc::default();
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    let text = two.get_text("txt").unwrap();
    assert_eq!(two.text_len(text), 100_000);
}

#[test]
fn split_surrogate_character() {
    type Change = fn(&mut Doc, TypeId);
    let changes: [(&str, Change); 3] = [
        ("👾", |doc, text| insert(doc, text, 1, "hi!", "")),
        ("👾👾", |doc, text| cut(doc, text, 1, 2)),
        ("👾👾", |doc, text| format(doc, text, 1, 2, BOLD)),
    ];
    for (own, change) in changes {
        let mut world = init(2);
        world.disconnect(1);
        world.at(0, |doc| {
            let text = text(doc);
            insert(doc, text, 0, own, "");
            change(doc, text);
        });
        world.compare();
    }
}

#[test]
fn search_marker_bug_1() {
    let mut world = init(2);
    let mut put = |user: usize, index: u64, own: &str| {
        world.at(user, |doc| {
            let text = text(doc);
            match own {
                "" => cut(doc, text, index, 5),
                own => insert(doc, text, index, own, ""),
            }
        });
        world.flush_all();
    };
    let steps = [(0, 0, "a_a"), (0, 2, "s"), (1, 3, "d")];
    steps.iter().for_each(|(user, index, own)| put(*user, *index, own));
    put(0, 0, "");
    steps.iter().for_each(|(user, index, own)| put(*user, *index, own));
    for user in 0..2 {
        world.at(user, |doc| {
            let text = text(doc);
            assert_eq!(plain(doc, text), "a_sda");
        });
    }
    world.compare();
}

#[test]
fn formatting_bug() {
    let (mut one, mut two) = (Doc::default(), Doc::default());
    let text1 = one.get_text("").unwrap();
    insert(&mut one, text1, 0, "\n\n\n", "");
    format(&mut one, text1, 0, 3, r#"{"url":"http://example.com"}"#);
    format(&mut one, text1, 1, 1, r#"{"url":"http://docs.yjs.dev"}"#);
    let text2 = two.get_text("").unwrap();
    format(&mut two, text2, 1, 1, r#"{"url":"http://docs.yjs.dev"}"#);
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    let line = |url: &str| format!(r#"{{"insert":"\n","attributes":{{"url":"http://{url}"}}}}"#);
    let want = [line("example.com"), line("docs.yjs.dev"), line("example.com")].join(",");
    assert_eq!(delta(&one, text1), format!("[{want}]"));
    assert_eq!(delta(&two, text2), format!("[{want}]"));
}

#[test]
fn delete_formatting() {
    let (mut one, mut two) = (Doc::default(), Doc::default());
    let text1 = one.get_text("").unwrap();
    insert(&mut one, text1, 0, "Attack ships on fire off the shoulder of Orion.", "");
    let text2 = two.get_text("").unwrap();
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    format(&mut one, text1, 13, 7, BOLD);
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    format(&mut one, text1, 16, 4, r#"{"bold":null}"#);
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    let want = concat!(
        r#"[{"insert":"Attack ships "},{"insert":"on ","attributes":{"bold":true}},"#,
        r#"{"insert":"fire off the shoulder of Orion."}]"#
    );
    assert_eq!(delta(&one, text1), want);
    assert_eq!(delta(&two, text2), want);
}

fn insert_text(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let at = random.int(0, doc.text_len(text));
    let own = format!("{}{}", random.int(0, 9999), random.word(0, 8));
    let mut want = plain(doc, text);
    insert(doc, text, at, &own, "");
    want.insert_str(at as usize, &own);
    assert_eq!(plain(doc, text), want);
}

fn delete_text(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let mut want = plain(doc, text);
    let at = random.int(0, want.len() as u64);
    let len = random.int(0, want.len() as u64 - at).min(2);
    cut(doc, text, at, len);
    want.drain(at as usize..(at + len) as usize);
    assert_eq!(plain(doc, text), want);
}

fn repeat(changes: &[fn(&mut Doc, &mut Random)], iterations: usize, seeds: u64) {
    for seed in 0..seeds {
        let mut world = apply_random(changes, iterations, seed + 1);
        let cleaned = world.at(0, |doc| {
            let text = text(doc);
            doc.clean_up_text_formatting(text).unwrap()
        });
        assert_eq!(cleaned, 0);
        world.compare();
    }
}

#[test]
fn repeat_generate_text_changes_5() {
    repeat(&[insert_text, delete_text], 5, 100);
}

#[test]
fn repeat_generate_text_changes_30() {
    repeat(&[insert_text, delete_text], 30, 50);
}

#[test]
fn repeat_generate_text_changes_300() {
    repeat(&[insert_text, delete_text], 300, 4);
}

const MARKS: [&str; 3] = [BOLD, r#"{"italic":true}"#, r##"{"italic":true,"color":"#888"}"##];

fn mark(random: &mut Random) -> &'static str {
    MARKS[random.int(0, 2) as usize]
}

fn mark_or_none(random: &mut Random) -> &'static str {
    MARKS.get(random.int(0, 3) as usize).unwrap_or(&"")
}

fn insert_marked(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let at = random.int(0, doc.text_len(text));
    let own = random.word(1, 8);
    insert(doc, text, at, &own, mark_or_none(random));
}

fn insert_embed(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let at = random.int(0, doc.text_len(text));
    let own = if random.bool() {
        Insert::Embed(parse(r#"{"image":"https://example.com/a.png"}"#))
    } else {
        let map = doc.create(TypeKind::Map);
        set(doc, map, &random.word(0, 8), &format!("\"{}\"", random.word(0, 8)));
        Insert::Type(map)
    };
    doc.text_insert(text, at, own, None).unwrap();
}

fn delete_marked(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let len = doc.text(text).len() as u64;
    let at = random.int(0, len);
    cut(doc, text, at, random.int(0, len - at).min(2));
}

fn format_marked(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let len = doc.text(text).len() as u64;
    let at = random.int(0, len);
    let count = random.int(0, len - at).min(2);
    format(doc, text, at, count, mark(random));
}

fn insert_code_block(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let at = random.int(0, doc.text(text).len() as u64);
    let mut ops = Vec::new();
    if at > 0 {
        ops.push(DeltaOp::Retain(at, None));
    }
    ops.push(DeltaOp::Insert(Insert::Text(random.word(1, 8).as_str().into()), None));
    ops.push(DeltaOp::Insert(Insert::Text("\n".into()), None));
    doc.apply_delta(text, ops).unwrap();
}

fn complex_delta(doc: &mut Doc, random: &mut Random) {
    let text = text(doc);
    let len = doc.text(text).len() as u64;
    let mut at = random.int(0, len.saturating_sub(1));
    let mut ops = Vec::new();
    if at > 0 {
        ops.push(DeltaOp::Retain(at, None));
    }
    for _ in 0..7 {
        if at >= len {
            break;
        }
        match random.int(0, 2) {
            0 => {
                let count = random.int(0, len - at).min(5);
                ops.push(DeltaOp::Retain(count, Some(attributes(mark(random)))));
                at += count;
            }
            1 => {
                let own = Some(mark_or_none(random)).filter(|own| !own.is_empty());
                let word = random.word(1, 3);
                ops.push(DeltaOp::Insert(Insert::Text(word.as_str().into()), own.map(attributes)));
            }
            _ => {
                let count = random.int(0, len - at).min(10);
                ops.push(DeltaOp::Delete(count));
                at += count;
            }
        }
    }
    doc.apply_delta(text, ops).unwrap();
}

const QUILL: [fn(&mut Doc, &mut Random); 6] =
    [insert_marked, insert_embed, delete_marked, format_marked, insert_code_block, complex_delta];

#[test]
fn repeat_generate_quill_changes_1() {
    repeat(&QUILL, 1, 100);
}

#[test]
fn repeat_generate_quill_changes_2() {
    repeat(&QUILL, 2, 100);
}

#[test]
fn repeat_generate_quill_changes_3() {
    repeat(&QUILL, 3, 100);
}

/// As upstream, formatting that says nothing may be left after this many.
#[test]
fn repeat_generate_quill_changes_30() {
    (0..50).for_each(|seed| apply_random(&QUILL, 30, seed + 1).compare());
}

#[test]
fn repeat_generate_quill_changes_300() {
    (0..4).for_each(|seed| apply_random(&QUILL, 300, seed + 1).compare());
}
