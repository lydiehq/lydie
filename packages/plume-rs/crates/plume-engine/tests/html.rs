//! HTML from a pasteboard, on the stack a phone gives a thread.

use plume_engine::definition::{LoadOptions, read_definition};
use plume_engine::html::{read_html, write_html};

const STANDARD: &str = include_str!("../../../../plume/definitions/standard.json");

fn on_a_phones_stack(html: String) -> Result<String, &'static str> {
    let thread = std::thread::Builder::new().stack_size(512 << 10);
    let read = move || {
        let preset = read_definition(STANDARD, &LoadOptions::default()).expect("a definition");
        let units: Vec<u16> = html.encode_utf16().collect();
        let slice = read_html(&units, &preset.names).map_err(|error| error.kind().name())?;
        let written = write_html(&slice.content, &preset.names).map_err(|e| e.kind().name())?;
        Ok(String::from_utf16_lossy(&written))
    };
    thread.spawn(read).expect("a thread").join().expect("no overflow")
}

fn nested(tag: &str, count: usize) -> String {
    format!("{}x{}", format!("<{tag}>").repeat(count), format!("</{tag}>").repeat(count))
}

#[test]
fn deep_nesting_does_not_run_out_of_stack() {
    for count in [1, 46, 47, 48, 60, 1900] {
        assert_eq!(on_a_phones_stack(nested("div", count)).as_deref(), Ok("<p>x</p>"), "{count}");
        assert_eq!(on_a_phones_stack(nested("i", count)).as_deref(), Ok("<p><em>x</em></p>"));
    }
    let quoted = on_a_phones_stack(nested("blockquote", 390)).unwrap();
    assert_eq!(quoted.matches("<blockquote>").count(), 390);
    let list = on_a_phones_stack("<ul><li>x".repeat(23)).unwrap();
    assert_eq!(list.matches("<li>").count(), 23);
    assert_eq!(on_a_phones_stack(nested("blockquote", 1000)), Err("RangeError"));
    assert_eq!(on_a_phones_stack(nested("div", 100_000)), Err("RangeError"));
}
