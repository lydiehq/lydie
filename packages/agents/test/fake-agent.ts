// An ACP agent for the tests: answers on stdin/stdout as a real one does, and what it does with a
// message depends on the message's first word.
import { createInterface } from "node:readline";

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId: "s1", update } });
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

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
      process.stderr.write(
        `mcp ${servers[0]?.url} ${servers[0]?.headers[0]?.value} key=${process.env.FAKE_KEY ?? ""}\n`,
      );
      send({ id, result: { sessionId: "s1" } });
    }
  } else if (method === "session/prompt") {
    void prompt(id!, params);
  } else if (method === "session/cancel") {
    cancel?.();
    cancel = null;
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
