// A chat is a page: the person's messages are block quotes, the agent's replies plain Markdown
// between them, so the page reads as a conversation in any Markdown editor.

// The person's message as it is appended to the page.
export function quoteMessage(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

// How much of an earlier conversation a new agent process is given (its newest part).
const MAX_EARLIER = 24_000;

// What a new agent process is told before the first message it gets: where it is, how to reach
// the workspace, and what was said before it started (the page as it is now).
export function preamble(input: { workspace: string; docId: string; earlier: string }): string {
  const lines = [
    `You are working inside Lydie, a notes app, in the workspace "${input.workspace}".`,
    'Read and change its pages with the "lydie" MCP tools, not by editing files.',
    `This conversation is kept as the page with id ${input.docId}. Lydie writes that page: ` +
      "do not edit it yourself.",
  ];
  const earlier = input.earlier.trim();
  if (earlier) {
    const cut = earlier.length > MAX_EARLIER;
    lines.push(
      "",
      "The conversation so far, from that page (block quotes are the person's messages)" +
        (cut ? ", its beginning left out:" : ":"),
      "",
      cut ? earlier.slice(-MAX_EARLIER) : earlier,
    );
  }
  return lines.join("\n");
}
