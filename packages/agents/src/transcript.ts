// What a new agent process is told before the first message it gets: where it is, how to reach
// the workspace, and what was said in the chat before it started.
import type { ChatMessage } from "./service.ts";

// How much of an earlier conversation a new agent process is given (its newest part).
const MAX_EARLIER = 24_000;

export function preamble(input: { workspace: string; earlier: readonly ChatMessage[] }): string {
  const lines = [
    `You are working inside Lydie, a notes app, in the workspace "${input.workspace}".`,
    'Read and change its pages with the "lydie" MCP tools, not by editing files.',
  ];
  if (input.earlier.length > 0) {
    const said = input.earlier
      .map((m) => `${m.role === "user" ? "Person" : "You"}: ${m.text.trim()}`)
      .join("\n\n");
    const cut = said.length > MAX_EARLIER;
    lines.push(
      "",
      `This conversation so far${cut ? ", its beginning left out" : ""}:`,
      "",
      cut ? said.slice(-MAX_EARLIER) : said,
    );
  }
  return lines.join("\n");
}

export const NEW_CHAT_TITLE = "New chat";

// A chat's title from its first message: the first line, cut at a word.
export function chatTitle(message: string, max = 60): string {
  const line = (message.trim().split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line || NEW_CHAT_TITLE;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
