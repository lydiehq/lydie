//! A document read from its text is the one its values make, and what is refused is refused.

use plume_model::{Node, Schema, Value, json};

fn schema() -> Schema {
    let spec = r#"{"nodes":{
        "doc":{"content":"block+"},
        "p":{"content":"inline*","group":"block","attrs":{"n":{"default":1},"m":{"default":null}}},
        "box":{"content":"block*","group":"block","attrs":{"need":{}}},
        "text":{"group":"inline"},
        "dot":{"inline":true,"group":"inline"}},
        "marks":{"b":{},"a":{"attrs":{"href":{}}}}}"#;
    Schema::new(&Value::parse(spec).unwrap()).unwrap()
}

#[test]
fn a_node_from_text_is_the_one_from_values() {
    let schema = schema();
    let texts = [
        r#"{"type":"doc","content":[{"type":"p","content":[{"type":"text","text":"a\"\\é\ud83d"}]}]}"#,
        r#" { "content" : [ { "type" : "p" } , { "type" : "p" , "attrs" : { "n" : 2 , "x" : 1 } } ] , "type" : "doc" } "#,
        r#"{"type":"p","content":[{"type":"text","text":"a"},{"type":"text","text":"b"},{"type":"dot"}]}"#,
        r#"{"type":"p","content":[{"type":"text","marks":[{"type":"a","attrs":{"href":"x"}},{"type":"b"}],"text":"a"}]}"#,
        // Members twice, of the wrong kind, unknown and where they do not count.
        r#"{"type":"doc","type":"p","content":[{"type":"dot"}],"content":[]}"#,
        r#"{"type":"p","content":[],"content":[{"type":"dot"}]}"#,
        r#"{"type":"p","content":null,"marks":null,"attrs":null,"more":[{"a":[1,"\n"]}]}"#,
        r#"{"type":"p","content":""}"#,
        r#"{"type":"p","content":{"type":"dot"}}"#,
        r#"{"type":"p","content":[null]}"#,
        r#"{"type":"p","marks":"b"}"#,
        r#"{"type":"p","marks":[{"type":"none"}]}"#,
        r#"{"type":"p","attrs":3}"#,
        r#"{"type":"p","attrs":{"n":null}}"#,
        r#"{"type":"text","text":"x","content":[null]}"#,
        r#"{"type":"text","text":""}"#,
        r#"{"type":"text"}"#,
        r#"{"type":"box"}"#,
        r#"{"type":"box","attrs":{"need":[1]}}"#,
        r#"{"type":7}"#,
        r#"{}"#,
        "null",
        "[]",
        "\"p\"",
        r#"{"type":"p"} x"#,
        r#"{"type":"p","more":[1,]}"#,
        r#"{"type":"p","more":"\x"}"#,
        "",
    ];
    for text in texts {
        let slow = Value::parse(text).and_then(|value| Node::from_json(schema, &value));
        let fast = json::parse_node(schema, text);
        match (slow, fast) {
            (Ok(slow), Ok(fast)) => {
                assert_eq!(slow.to_json().to_json(), fast.to_json().to_json(), "{text}");
            }
            (Err(slow), Err(fast)) => assert_eq!(slow.kind().name(), fast.kind().name(), "{text}"),
            (slow, fast) => panic!("{text}: {} and {}", slow.is_ok(), fast.is_ok()),
        }
    }
}

#[test]
fn parts_of_a_text_are_found_without_reading_them() {
    let items = json::items(r#" [ 1 , {"a":[2, "]"]} ,"x\"" ] "#).unwrap();
    assert_eq!(items, ["1", r#"{"a":[2, "]"]}"#, r#""x\"""#]);
    for wrong in ["", "{}", "[1", "[1,]", "[1] 2", r#"["\q"]"#, "[tru]"] {
        assert!(json::items(wrong).is_err(), "{wrong}");
    }
    let members = json::members(r#"{"a":1,"\u0062":[{}]}"#).unwrap();
    let members: Vec<_> =
        members.iter().map(|(name, value)| (name.to_string_lossy(), *value)).collect();
    assert_eq!(members, [("a".into(), "1"), ("b".into(), "[{}]")]);
    assert!(json::members("3").unwrap().is_empty());
}

#[test]
fn a_string_in_utf_8_keeps_pairs_and_marks_halves() {
    let said = |json: &str| json::unquoted(json).unwrap();
    assert_eq!(said(r#""a\n\"b\"\/é""#), "a\n\"b\"/é");
    assert_eq!(said(r#""\ud83d\ude00""#), "😀");
    assert_eq!(said(r#""\ud83d\ud83d\ude00\ude00x\ud83d""#), "\u{fffd}😀\u{fffd}x\u{fffd}");
    assert_eq!(said(r#""\ud83dx\ude00""#), "\u{fffd}x\u{fffd}");
    assert!(json::unquoted("1").is_err());
}
