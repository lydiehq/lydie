import { API, api } from "./core.ts";
import type { User } from "./core.ts";

// An agent on the hosted MCP server, with a token of its own.
export class Agent {
  private calls = 0;

  private constructor(private readonly secret: string) {}

  static async connect(user: User, workspaceId: string): Promise<Agent> {
    const { secret } = await api<{ secret: string }>(
      user.token,
      `/v1/workspaces/${workspaceId}/api-tokens`,
      { name: "Agent" },
    );
    return new Agent(secret);
  }

  // What the tool answers, or null when it says no.
  async call<T>(name: string, input: Record<string, unknown>): Promise<T | null> {
    const response = await fetch(`${API}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.secret}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++this.calls,
        method: "tools/call",
        params: { name, arguments: input },
      }),
    });
    const { result, error } = (await response.json()) as {
      result?: { isError?: boolean; content: { text: string }[] };
      error?: { message: string };
    };
    if (error) throw new Error(`${name}: ${error.message}`);
    if (result!.isError) return null;
    return JSON.parse(result!.content[0]!.text) as T;
  }
}
