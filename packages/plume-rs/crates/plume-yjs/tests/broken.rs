//! Updates with bytes changed, cut short or out of thin air: an error or some document, never a panic, and
//! what is left can be read and written.

use plume_yjs::*;

struct Random(u64);

impl Random {
    fn below(&mut self, end: usize) -> usize {
        self.0 = self.0.wrapping_mul(0x5851_f42d_4c95_7f2d).wrapping_add(0x1405_7b7e_f767_814f);
        (self.0 >> 33) as usize % end
    }
}

fn whole() -> Vec<Vec<u8>> {
    let mut one = Doc::new(3);
    one.record_updates();
    let page = one.get_xml_fragment("page").unwrap();
    let line = one.create(TypeKind::XmlElement("paragraph".into()));
    one.map_set(line, &"level".into(), New::Any(Any::Number(2.0))).unwrap();
    let words = one.create(TypeKind::XmlText);
    one.text_insert(words, 0, Insert::Text("some words 😀".into()), None).unwrap();
    one.list_insert(line, 0, vec![New::Type(words)]).unwrap();
    one.list_insert(page, 0, vec![New::Type(line), New::Any(Any::Bool(true))]).unwrap();
    let mut two = Doc::new(9);
    two.record_updates();
    for (update, _) in one.take_updates() {
        two.apply_update(&update).unwrap();
    }
    let page = two.get_xml_fragment("page").unwrap();
    let line = two.child_types(page)[0];
    let words = two.child_types(line)[0];
    let bold = plume_model::Value::parse(r#"{"bold":true}"#).unwrap();
    let bold = plume_model::Object::clone(bold.as_object().unwrap());
    two.text_format(words, 2, 4, bold).unwrap();
    two.text_delete(words, 1, 2).unwrap();
    two.list_delete(page, 1, 1).unwrap();
    let mut updates: Vec<_> = two.take_updates().into_iter().map(|(update, _)| update).collect();
    updates.push(two.encode_state(None).unwrap());
    updates
}

fn use_it(doc: &mut Doc) {
    let Ok(page) = doc.get_xml_fragment("page") else { return };
    doc.list(page);
    for child in doc.child_types(page) {
        doc.map(child);
        for text in doc.child_types(child) {
            if doc.kind(text).is_text() {
                doc.delta(text);
                let _ = doc.text_insert(text, 1, Insert::Text("x".into()), None);
                let _ = doc.text_delete(text, 0, 3);
            }
        }
    }
    let _ = doc.list_insert(page, 0, vec![New::Any(Any::Null)]);
    let _ = doc.list_delete(page, 0, 1);
    let _ = doc.encode_state(None);
    doc.encode_state_vector();
}

fn run(updates: &[Vec<u8>]) {
    let mut doc = Doc::new(20);
    for update in updates {
        let _ = doc.apply_update(update);
        let _ = encode_state_vector_from_update(update);
    }
    use_it(&mut doc);
    let _ = merge_updates(updates);
    let _ = diff_update(&updates[0], &doc.encode_state_vector());
}

#[test]
fn broken_updates_do_no_harm() {
    let good = whole();
    let mut random = Random(5);
    for _ in 0..15_000 {
        let mut updates = good.clone();
        for _ in 0..1 + random.below(3) {
            let at = random.below(updates.len());
            let own = &mut updates[at];
            let byte = random.below(own.len());
            match random.below(4) {
                0 => own[byte] = random.below(256) as u8,
                1 => own[byte] ^= 1 << random.below(8),
                2 => own.truncate(byte.max(1)),
                _ => own.insert(byte, random.below(256) as u8),
            }
        }
        run(&updates);
    }
}

#[test]
fn noise_does_no_harm() {
    let mut random = Random(6);
    for _ in 0..15_000 {
        let small = random.below(2) == 0;
        let bytes = (0..1 + random.below(40))
            .map(|_| if small { random.below(12) as u8 } else { random.below(256) as u8 });
        run(&[bytes.collect()]);
    }
}
