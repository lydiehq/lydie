// An ACP agent for the tests: answers on stdin/stdout as a real one does, and what it does with a
// message depends on the message's first word.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId: "s1", update } });
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

// Between a tool call's first input and its action. With FAKE_HOLD_DIR set, a test that must see
// that moment holds the agent there until it writes a file named after the step.
async function pause(step: string, ms: number) {
  const dir = process.env.FAKE_HOLD_DIR;
  if (!dir) return await new Promise((resolve) => setTimeout(resolve, ms));
  while (!existsSync(join(dir, step))) await new Promise((resolve) => setTimeout(resolve, 20));
}

// The MCP server the client gave this session.
let mcp: { url: string; token: string } | null = null;

// One MCP tool call over Streamable HTTP, as a real agent's MCP client makes it.
async function callTool(name: string, args: object): Promise<void> {
  if (!mcp) return;
  const headers: Record<string, string> = {
    Authorization: mcp.token,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const post = (body: object) =>
    fetch(mcp!.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  const started = await post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fake-agent", version: "1" },
    },
  });
  await started.text();
  headers["mcp-session-id"] = started.headers.get("mcp-session-id") ?? "";
  await (await post({ method: "notifications/initialized" })).text();
  await (await post({ id: 2, method: "tools/call", params: { name, arguments: args } })).text();
}

// What this agent lets a chat choose, as ACP config options.
let model = "fast";
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { value: "fast", name: "Fast", description: "Quick answers" },
      { value: "smart", name: "Smart", description: "Hard problems" },
    ],
  },
];

let nextId = 100;
const answers = new Map<number, (result: unknown) => void>();
let cancel = null as (() => void) | null;

async function prompt(id: number, params: Record<string, unknown>) {
  const blocks = params.prompt as { type: string; text: string }[];
  const text = blocks.at(-1)?.text ?? "";
  const done = (stopReason = "end_turn") => send({ id, result: { stopReason } });
  if (text.startsWith("crash")) {
    process.stderr.write("something broke\n");
    process.exit(1);
  }
  if (text.startsWith("hang")) {
    cancel = () => done("cancelled");
    return;
  }
  if (text.startsWith("late")) {
    // Asks for a permission after it was told to cancel, as an agent with a call in flight can.
    cancel = () => {
      const askId = nextId++;
      answers.set(askId, (result) => {
        const outcome = (result as { outcome: { outcome: string } }).outcome.outcome;
        say(`answer:${outcome}`);
        done("cancelled");
      });
      send({
        id: askId,
        method: "session/request_permission",
        params: {
          sessionId: "s1",
          toolCall: { toolCallId: "t8", title: "Delete a page" },
          options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
        },
      });
    };
    return;
  }
  if (text.startsWith("tool")) {
    say("Looking.");
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Search pages",
      status: "pending",
    });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
    say("Found it.");
    return done();
  }
  update({ sessionUpdate: "usage_update", used: 2500, size: 10000 });
  if (text.startsWith("echo")) {
    // Everything it was sent, so a test can read what the client added.
    say(text.replaceAll("\n", " | "));
    return done();
  }
  if (text.startsWith("model")) {
    say(`model:${model}`);
    return done();
  }
  if (text.startsWith("write")) {
    // As Claude Code does it: the call appears, then its input a field at a time, then it runs.
    const title = text.slice("write".length).trim() || "Untitled";
    const markdown =
      "## Plan\n\nFirst the old town, then the river.\n\n- Tram 28\n- Pastéis de nata";
    const call = { toolCallId: "w1", name: "mcp__lydie__create_doc" };
    update({
      sessionUpdate: "tool_call",
      ...call,
      title: "lydie: create_doc",
      status: "pending",
      rawInput: {},
    });
    update({ sessionUpdate: "tool_call_update", ...call, rawInput: { title } });
    await pause("write", 600);
    update({ sessionUpdate: "tool_call_update", ...call, rawInput: { title, markdown } });
    await callTool("create_doc", { title, markdown }).catch(() => {});
    update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
    say(`I wrote ${title}.`);
    return done();
  }
  if (text.startsWith("rewrite")) {
    // An edit of the page the message points at with "@": the call names the page, and a
    // moment later what it changes there.
    const id = /page id ([0-9a-f-]{36})/.exec(text)?.[1] ?? "";
    const edits = [
      { type: "replace", oldStr: "A note.", newStr: "A note, rewritten to be longer than it was." },
    ];
    const call = { toolCallId: "u1", name: "mcp__lydie__update_doc" };
    update({
      sessionUpdate: "tool_call",
      ...call,
      title: "lydie: update_doc",
      status: "pending",
      rawInput: {},
    });
    update({ sessionUpdate: "tool_call_update", ...call, rawInput: { id } });
    await pause("rewrite", 900);
    update({ sessionUpdate: "tool_call_update", ...call, rawInput: { id, edits } });
    await callTool("update_doc", { id, edits }).catch(() => {});
    update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
    say("I rewrote it.");
    return done();
  }
  if (text.startsWith("ask")) {
    const askId = nextId++;
    const outcome = await new Promise<{ outcome: { outcome: string; optionId?: string } }>(
      (resolve) => {
        answers.set(askId, resolve as (result: unknown) => void);
        send({
          id: askId,
          method: "session/request_permission",
          params: {
            sessionId: "s1",
            toolCall: { toolCallId: "t9", title: "Create a page" },
            options: [
              { optionId: "yes", name: "Allow", kind: "allow_once" },
              { optionId: "no", name: "Reject", kind: "reject_once" },
            ],
          },
        });
      },
    );
    say(
      outcome.outcome.outcome === "selected" ? `answer:${outcome.outcome.optionId}` : "answer:none",
    );
    return done();
  }
  if (text.startsWith("slow")) {
    say("one ");
    await new Promise((resolve) => setTimeout(resolve, 150));
    say("two");
    return done();
  }
  say(`blocks:${blocks.length} `);
  say(`said:${text}`);
  done();
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const message = JSON.parse(line) as Message;
  if (message.method === undefined) {
    if (message.id !== undefined) answers.get(message.id)?.(message.result);
    continue;
  }
  const { id, method, params = {} } = message;
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: process.env.FAKE_NO_HTTP !== "1" } },
      },
    });
  } else if (method === "session/new") {
    if (process.env.FAKE_AUTH === "1") {
      send({ id, error: { code: -32000, message: "Authentication required" } });
    } else {
      const servers = params.mcpServers as { url: string; headers: { value: string }[] }[];
      if (servers[0]) mcp = { url: servers[0].url, token: servers[0].headers[0]?.value ?? "" };
      process.stderr.write(
        `mcp ${servers[0]?.url} ${servers[0]?.headers[0]?.value} key=${process.env.FAKE_KEY ?? ""}\n`,
      );
      send({ id, result: { sessionId: "s1", configOptions: configOptions() } });
      send({
        method: "auth/status_update",
        params: { accounts: [{ label: "Fake Plus", active: true, email: "me@example.com" }] },
      });
    }
  } else if (method === "session/set_config_option") {
    if (params.configId === "model") model = String(params.value);
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/prompt") {
    void prompt(id!, params);
  } else if (method === "session/cancel") {
    cancel?.();
    cancel = null;
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
