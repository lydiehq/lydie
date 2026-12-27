use std::hint::black_box;
use std::time::Instant;

use plume_model::{Error, Mark, Node, Result, Schema, Slice, Value};
use plume_transform::{Transform, find_wrapping};

/// Runs one of `harness/bench.ts`'s operations many times, each on the document as it was.
pub fn bench(schema: Schema, input: &Value) -> Result<Value> {
    let json = input.get("doc");
    let doc = schema.node_from_json(json)?;
    let op = input.get("op");
    let int = |name: &str| op.get(name).as_int().unwrap_or_default();
    let (from, to, pos, depth) = (int("from"), int("to"), int("pos"), int("depth"));
    let slice = Slice::from_json(schema, op.get("slice"))?;
    let mark = op.get("mark");
    let mark = if mark.truthy() { Some(Mark::from_json(schema, mark)?) } else { None };
    let name = op.get("op").to_js_string().to_string_lossy();
    let change = |run: &dyn Fn(&mut Transform) -> Result<()>| -> Result<Node> {
        let mut tr = Transform::new(doc.clone());
        run(&mut tr)?;
        Ok(tr.doc)
    };
    let once = || match name.as_str() {
        "parse" => schema.node_from_json(json),
        "check" => doc.check().map(|()| doc.clone()),
        "trReplace" => change(&|tr| tr.replace(from, to, &slice)),
        "split" => change(&|tr| tr.split(pos, depth, None)),
        "deleteRange" => change(&|tr| tr.delete_range(from, to)),
        "addMark" => change(&|tr| mark.iter().try_for_each(|mark| tr.add_mark(from, to, mark))),
        "wrap" => {
            let at = doc.resolve(from)?;
            let range = at.block_range(&at).ok_or_else(|| Error::range("No range"))?;
            let quote = schema.node_type("blockquote")?;
            let wrapping = find_wrapping(&range, quote, &Value::Null)?;
            change(&|tr| tr.wrap(&range, wrapping.as_deref().unwrap_or_default()))
        }
        _ => Err(Error::range(format!("No benchmark {name}"))),
    };
    let times = input.get("times").as_int().filter(|times| *times > 0);
    let times = times.ok_or_else(|| Error::range("No number of times"))?;
    let start = Instant::now();
    for _ in 0..times {
        black_box(once()?);
    }
    let nanoseconds = start.elapsed().as_nanos() as f64;
    Ok(Value::object([("nanoseconds", nanoseconds.into())]))
}
