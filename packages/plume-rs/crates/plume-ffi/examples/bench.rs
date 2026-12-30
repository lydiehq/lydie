//! `harness/bench.ts` runs this: a file with a schema, a document and operations in, a line of JSON
//! with the microseconds each takes out. `harness/bench-js.ts` does the same in JavaScript.

use std::hint::black_box;
use std::time::Instant;

use plume_model::{Error, Mark, Node, Result, Schema, Slice, Value, json};
use plume_transform::{Transform, find_wrapping};

type Work<'a> = Box<dyn Fn() -> Result<Node> + 'a>;

fn change(doc: &Node, run: impl Fn(&mut Transform) -> Result<()>) -> Result<Node> {
    let mut tr = Transform::new(doc.clone());
    run(&mut tr)?;
    Ok(tr.doc)
}

fn work<'a>(schema: Schema, json: &'a Value, doc: &'a Node, op: &'a Value) -> Result<Work<'a>> {
    let int = |name: &str| op.get(name).as_int().unwrap_or_default();
    let (from, to, pos, depth) = (int("from"), int("to"), int("pos"), int("depth"));
    let slice = Slice::from_json(schema, op.get("slice"))?;
    Ok(match op.get("op").to_js_string().to_string_lossy().as_str() {
        "parse" => Box::new(move || schema.node_from_json(json)),
        "check" => Box::new(|| doc.check().map(|()| doc.clone())),
        "trReplace" => Box::new(move || change(doc, |tr| tr.replace(from, to, &slice))),
        "split" => Box::new(move || change(doc, |tr| tr.split(pos, depth, None))),
        "deleteRange" => Box::new(move || change(doc, |tr| tr.delete_range(from, to))),
        "addMark" => {
            let mark = Mark::from_json(schema, op.get("mark"))?;
            Box::new(move || change(doc, |tr| tr.add_mark(from, to, &mark)))
        }
        "wrap" => {
            let quote = schema.node_type(&op.get("type").to_js_string().to_string_lossy())?;
            Box::new(move || {
                let at = doc.resolve(from)?;
                let range = at.block_range(&at).ok_or_else(|| Error::range("No range"))?;
                let wrapping = find_wrapping(&range, quote, &Value::Null)?.unwrap_or_default();
                change(doc, |tr| tr.wrap(&range, &wrapping))
            })
        }
        name => return Err(Error::range(format!("No benchmark {name}"))),
    })
}

fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let file = std::env::args().nth(1).ok_or("a file, please")?;
    let input = json::parse(&std::fs::read(file)?)?;
    let schema = Schema::new(input.get("schema"))?;
    let doc = schema.node_from_json(input.get("doc"))?;
    let mut results = Vec::new();
    for op in input.get("ops").as_array().unwrap_or_default() {
        let run = work(schema, input.get("doc"), &doc, op)?;
        let round = |times: u32| -> Result<f64> {
            let start = Instant::now();
            for _ in 0..times {
                black_box(run()?);
            }
            Ok(start.elapsed().as_secs_f64() * 1e6 / f64::from(times))
        };
        let times = (20_000.0 / round(3)?.max(0.1)).clamp(3.0, 5000.0) as u32;
        // The best round: on a busy machine the others measure the neighbours.
        let mut best = f64::INFINITY;
        for _ in 0..25 {
            best = best.min(round(times)?);
        }
        results.push(Value::Number(best));
    }
    println!("{}", Value::array(results).to_json());
    Ok(())
}
