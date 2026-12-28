//! `harness/bench-plume.ts` runs this: `harness/bench-plume-js.ts` in Rust.

use std::hint::black_box;
use std::time::Instant;

use plume_engine::Host;
use plume_model::{Error, Result, Value, json};

fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let file = std::env::args().nth(1).ok_or("a file, please")?;
    let input = json::parse(&std::fs::read(file)?)?;
    let mut host = Host::default();
    let results = input.as_array().unwrap_or_default().iter().map(|measure| -> Result<Value> {
        let open = Value::array(vec![measure.get("open").clone()]).to_json();
        let start = Instant::now();
        let opened = host.call("open", open.as_bytes())?;
        let took = start.elapsed().as_secs_f64() * 1e6;
        let digits = opened[6..].iter().take_while(|byte| byte.is_ascii_digit()).count();
        let id = json::parse(&opened[6..6 + digits])?;
        drop(opened);
        let mut run = |call: &Value| -> Result<f64> {
            let [method, args @ ..] = call.as_array().unwrap_or_default() else {
                return Err(Error::range("A call has a method"));
            };
            let args = std::iter::once(&id).chain(args).cloned().collect();
            let args = Value::array(args).to_json();
            let method = method.to_js_string().to_string_lossy();
            let start = Instant::now();
            black_box(host.call(&method, args.as_bytes())?);
            Ok(start.elapsed().as_secs_f64() * 1e6)
        };
        for call in measure.get("before").as_array().unwrap_or_default() {
            run(call)?;
        }
        let each = measure.get("each").as_array().unwrap_or_default().iter();
        let times = each.map(|call| run(call).map(Value::Number)).collect::<Result<Vec<_>>>()?;
        host.call("close", Value::array(vec![id]).to_json().as_bytes())?;
        Ok(if times.is_empty() { vec![Value::Number(took)] } else { times }.into())
    });
    let results = results.collect::<Result<Vec<Value>>>()?;
    println!("{}", Value::array(results).to_json());
    Ok(())
}
