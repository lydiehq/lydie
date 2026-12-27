//! Replays `cases/`: what the fuzzer found or nearly missed, and a sample of random cases, against
//! what ProseMirror answered. No JavaScript needed.

use std::fs;
use std::path::{Path, PathBuf};

use plume_ffi::{call, run};
use plume_model::{Schema, Value};

fn read_cases() -> Vec<(String, Value)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../cases");
    let mut files: Vec<PathBuf> =
        fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    let mut cases = Vec::new();
    for file in files {
        let name = file.file_name().unwrap().to_string_lossy().into_owned();
        let text = fs::read_to_string(&file).unwrap();
        if name.ends_with(".json") {
            cases.push((name, Value::parse(&text).unwrap()));
        } else {
            for (i, line) in text.lines().enumerate() {
                cases.push((format!("{name}:{}", i + 1), Value::parse(line).unwrap()));
            }
        }
    }
    cases
}

#[test]
fn the_kept_cases_answer_as_prosemirror_does() {
    let cases = read_cases();
    assert!(cases.len() > 100);
    for (name, case) in cases {
        let answer = match Schema::new(case.get("schema")) {
            Ok(schema) => run(schema, case.get("input")),
            Err(error) => Value::array(vec![plume_ffi::failure(&error)]),
        };
        assert_eq!(answer.to_json(), case.get("expected").to_json(), "{name}");
    }
}

#[test]
fn a_call_that_cannot_be_answered_says_so() {
    let said = |method, input: &[u8]| String::from_utf8(call(method, input)).unwrap();
    assert_eq!(
        said("nothing", b"{}"),
        r#"{"error":"RangeError","message":"A session's number, please"}"#
    );
    assert_eq!(said("dispatch", b"[7,{}]"), r#"{"error":"Error","message":"plume: no session 7"}"#);
    assert_eq!(said("run", b"{"), r#"{"error":"SyntaxError"}"#);
    assert_eq!(said("run", b"\xff"), r#"{"error":"SyntaxError"}"#);
    assert_eq!(said("run", br#"{"schema":-1}"#), r#"{"error":"RangeError"}"#);
}

#[test]
fn deep_nesting_is_refused_and_does_not_crash() {
    let deep = "[".repeat(100_000);
    assert_eq!(call("echo", deep.as_bytes()), br#"{"error":"RangeError"}"#);
}

#[test]
fn the_deepest_document_fits_a_phone_threads_stack() {
    let levels = 495;
    let quote = r#"{"type":"blockquote","content":["#;
    let doc = format!(
        r#"{{"type":"doc","content":[{}{{"type":"paragraph"}}{}]}}"#,
        quote.repeat(levels),
        "]}".repeat(levels)
    );
    let schema = r#"{"nodes":{
        "doc":{"content":"block+"},
        "paragraph":{"content":"text*","group":"block"},
        "blockquote":{"content":"block+","group":"block"},
        "text":{}}}"#;
    let pos = levels + 1;
    let ops = format!(
        r#"[{{"op":"check"}},{{"op":"trReplace","from":{pos},"to":{pos},
            "slice":{{"content":[{{"type":"text","text":"a"}}]}}}},
            {{"op":"split","pos":{pos},"depth":400}},{{"op":"invertAll"}}]"#
    );
    let work = move || {
        let schema = Schema::new(&Value::parse(schema).unwrap()).unwrap();
        let input = Value::parse(&format!(r#"{{"doc":{doc},"ops":{ops}}}"#)).unwrap();
        let answer = run(schema, &input);
        let answer = answer.as_array().unwrap();
        assert_eq!(answer[0].to_json(), "true");
        assert_eq!(answer[1].get("steps").as_array().unwrap().len(), 1);
        assert_eq!(answer[2].get("steps").as_array().unwrap().len(), 1);
        assert_eq!(answer[3].get("eq").to_json(), "true");
    };
    // Without optimisation the stack frames are several times as large.
    let size = if cfg!(debug_assertions) { 4096 } else { 512 };
    std::thread::Builder::new().stack_size(size * 1024).spawn(work).unwrap().join().unwrap();
}
