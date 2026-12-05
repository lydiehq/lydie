// The button and the list as markup (react-dom/server: no DOM needed). Loading and the popover's
// opening are React Aria's and the host's; what is drawn from the contributors is checked here.
import { describe, expect, it } from "bun:test";

import type { Activity, Actor, AppApi } from "@lydie/plugin-api";
import { renderToStaticMarkup } from "react-dom/server";

import { contributorsOf } from "./contributors.ts";
import { readActivity, WhoPanel, WhoWorked } from "./WhoWorked.tsx";

const maya: Actor = { type: "user", id: "maya" };
const claude: Actor = { type: "agent", app: "claude-code", id: "s1", onBehalfOf: "maya" };
const people = new Map([
  ["maya", { name: "Maya Lindqvist", email: null, image: null }],
  ["jonas", { name: "Jonas Berg", email: null, image: null }],
]);

let n = 0;
function row(actor: Actor, type: Activity["type"], minutesAgo: number): Activity {
  n += 1;
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    workspaceId: "w1",
    actor,
    sessionId: null,
    type,
    targetId: "11111111-1111-4111-8111-111111111111",
    targetTitle: "Roadmap",
    data: {},
    count: 1,
    firstAt: at,
    lastAt: at,
  };
}

const contributors = contributorsOf([
  row(claude, "doc.bodyUpdated", 1),
  row(maya, "doc.created", 60),
  row({ type: "user", id: "jonas" }, "thread.created", 90),
  row({ type: "agent", app: "cursor", id: "s2", onBehalfOf: "jonas" }, "doc.renamed", 120),
]);

describe("WhoWorked", () => {
  it("names everyone in the button's label and shows three faces and a count", () => {
    const html = renderToStaticMarkup(
      <WhoWorked
        contributors={contributors}
        people={people}
        me="jonas"
        writing={false}
        onVersions={null}
        onActivity={null}
      />,
    );
    expect(html).toContain('aria-label="Worked on by Claude Code, Maya Lindqvist and 2 others"');
    expect(html.match(/data-bot-avatar/g)).toHaveLength(1);
    expect(html).toContain("+1");
    // Maya and you; in the pile Claude goes without Maya as a badge.
    expect(html.match(/data-avatar/g)).toHaveLength(2);
  });

  it("circles the agent that is writing", () => {
    const html = renderToStaticMarkup(
      <WhoWorked
        contributors={contributors}
        people={people}
        me="jonas"
        writing
        onVersions={null}
        onActivity={null}
      />,
    );
    expect(html.match(/data-writing/g)).toHaveLength(1);
  });
});

describe("WhoPanel", () => {
  it("lists each one with whom an agent worked for, what they did and when", () => {
    const html = renderToStaticMarkup(
      <WhoPanel
        contributors={contributors}
        people={people}
        me="jonas"
        writing
        onVersions={() => {}}
        onActivity={null}
      />,
    );
    const text = html.replace(/<[^>]+>/g, "|");
    expect(text).toContain("Claude Code| for Maya Lindqvist|");
    expect(text).toContain("Writing now");
    expect(text).toContain("Maya Lindqvist||");
    expect(text).toContain("Created the page");
    expect(text).toContain("You");
    expect(text).toContain("Commented");
    expect(text).toContain("Cursor| for you|");
    expect(text).toContain("Version history");
    expect(text).not.toContain("All activity");
    // Each one is a button that opens what they are; Claude has its mark, not the sparkle.
    expect(html.match(/<button/g)).toHaveLength(5);
    expect(html).toContain('data-agent-mark="claude"');
    expect(html).toContain('data-agent-mark="cursor"');
  });

  it("shows what one of them is and what they did on the page", () => {
    const html = renderToStaticMarkup(
      <WhoPanel
        contributors={contributors}
        people={people}
        me="jonas"
        writing={false}
        onVersions={() => {}}
        onActivity={() => {}}
        initialOpen="agent:claude-code:maya"
      />,
    );
    const text = html.replace(/<[^>]+>/g, "|");
    expect(html).toContain('data-testid="who-worked-detail"');
    expect(text).toContain("Who worked on this");
    expect(text).toContain("Claude Code||App|");
    expect(text).toContain("Works for Maya Lindqvist");
    expect(text).toContain("On this page");
    expect(text).toContain("Edited");
    expect(text).not.toContain("Cursor");
    // The footer is about them: their activity, not the page's versions.
    expect(text).toContain("All activity by Claude Code");
    expect(text).not.toContain("Version history");
  });
});

describe("readActivity", () => {
  // Pages of one row each; `cursor` is the index of the next page.
  function app(mode: "local" | "synced", pages: number) {
    const calls: { where: string; input: { cursor?: string } }[] = [];
    const answer = (where: string) => async (_id: string, input: { cursor?: string }) => {
      calls.push({ where, input });
      const at = Number(input.cursor ?? 0);
      return {
        items: [row(maya, "doc.bodyUpdated", at)],
        nextCursor: at + 1 < pages ? String(at + 1) : null,
      };
    };
    const fake = {
      workspace: { mode },
      backend: { execute: answer("local") },
      services: { account: { callContract: answer("server") } },
    } as unknown as AppApi;
    return { fake, calls };
  }
  const query = { workspaceId: "w1", targetId: "11111111-1111-4111-8111-111111111111" };

  it("follows the cursor to the last page, where the window keeps the activity", async () => {
    const { fake, calls } = app("local", 3);
    expect(await readActivity(fake, query)).toHaveLength(3);
    expect(calls.map((c) => [c.where, c.input.cursor])).toEqual([
      ["local", undefined],
      ["local", "1"],
      ["local", "2"],
    ]);
  });

  it("asks the server in a synced window, and stops after five pages", async () => {
    const { fake, calls } = app("synced", 9);
    expect(await readActivity(fake, query)).toHaveLength(5);
    expect(calls.every((c) => c.where === "server")).toBe(true);
  });
});
