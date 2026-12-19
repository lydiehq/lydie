//! The engine bundle (dist/plume.js) in QuickJS, in this process and on the thread the
//! window runs on. Every call is synchronous.

use std::time::Instant;

use rquickjs::{Context, Function, Object, Runtime};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Marker {
    pub kind: String,
    pub value: Option<i64>,
    pub checked: Option<bool>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ContainerStyle {
    pub indent: Option<u8>,
    pub marker: Option<Marker>,
    pub bar: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Container {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub style: ContainerStyle,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct MarkValue {
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct MarkRun {
    pub from: usize,
    pub to: usize,
    pub marks: Vec<MarkValue>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Block {
    pub key: String,
    pub kind: String,
    #[serde(rename = "type")]
    pub node: String,
    pub attrs: Value,
    pub containers: Vec<Container>,
    pub lead: usize,
    pub text: String,
    pub runs: Vec<MarkRun>,
    pub code: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Point {
    pub block: String,
    pub offset: usize,
}

impl Point {
    pub fn json(&self) -> Value {
        json!({ "block": self.block, "offset": self.offset })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct SelectionRange {
    pub anchor: Point,
    pub head: Point,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Patch {
    #[serde(rename = "type")]
    pub kind: String,
    pub after: Option<String>,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub insert: Vec<Block>,
    pub block: Option<Block>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FormatBlock {
    #[serde(rename = "type")]
    pub node: String,
    pub attrs: Value,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FormatState {
    pub marks: Vec<String>,
    pub block: Option<FormatBlock>,
    pub containers: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Update {
    pub rev: u64,
    pub handled: bool,
    pub reset: Option<Vec<Block>>,
    pub patches: Vec<Patch>,
    pub selection: Option<SelectionRange>,
    pub format: FormatState,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Snapshot {
    #[serde(default)]
    pub id: i32,
    pub rev: u64,
    pub blocks: Vec<Block>,
    pub selection: Option<SelectionRange>,
    pub format: FormatState,
}

pub struct Engine {
    context: Context,
    _runtime: Runtime,
    session: i32,
    pub rev: u64,
    pub last_ms: f64,
    pub slowest_ms: f64,
}

impl Engine {
    pub fn new(script: &str) -> Self {
        let runtime = Runtime::new().expect("a QuickJS runtime");
        let context = Context::full(&runtime).expect("a QuickJS context");
        context.with(|ctx| ctx.eval::<(), _>(script).expect("the engine bundle runs"));
        Self { context, _runtime: runtime, session: 0, rev: 0, last_ms: 0.0, slowest_ms: 0.0 }
    }

    fn call(&self, method: &str, argument: Option<String>, with_session: bool) -> String {
        self.context.with(|ctx| {
            let plume: Object = ctx.globals().get("Plume").expect("globalThis.Plume");
            let function: Function = plume.get(method).expect("a host method");
            let result: rquickjs::Result<String> = match (with_session, argument) {
                (true, Some(argument)) => function.call((self.session, argument)),
                (true, None) => function.call((self.session,)),
                (false, Some(argument)) => function.call((argument,)),
                (false, None) => function.call(()),
            };
            result.unwrap_or_else(|error| panic!("plume {method}: {error} {:?}", ctx.catch()))
        })
    }

    pub fn open(&mut self, doc: Value) -> Snapshot {
        let config = json!({ "doc": doc, "mac": cfg!(target_os = "macos") });
        let snapshot: Snapshot =
            serde_json::from_str(&self.call("open", Some(config.to_string()), false)).expect("a snapshot");
        self.session = snapshot.id;
        self.rev = snapshot.rev;
        snapshot
    }

    pub fn dispatch(&mut self, mut intent: Value) -> Update {
        intent["rev"] = json!(self.rev);
        let start = Instant::now();
        let answer = self.call("dispatch", Some(intent.to_string()), true);
        self.last_ms = start.elapsed().as_secs_f64() * 1000.0;
        self.slowest_ms = self.slowest_ms.max(self.last_ms);
        let update: Update = serde_json::from_str(&answer).expect("an update");
        self.rev = update.rev;
        update
    }

    pub fn remote(&mut self, text: &str) -> Update {
        let update: Update =
            serde_json::from_str(&self.call("remote", Some(text.to_string()), true)).expect("an update");
        self.rev = update.rev;
        update
    }

    pub fn snapshot(&mut self) -> Snapshot {
        let snapshot: Snapshot = serde_json::from_str(&self.call("snapshot", None, true)).expect("a snapshot");
        self.rev = snapshot.rev;
        snapshot
    }
}
