import { describe, expect, it } from "bun:test";

import { formatDuration, toolLabel, workedLabel, workingLabel } from "./present.ts";

const tool = (name: string | null, subject: string | null = null, title = "Something") => ({
  id: name ?? "x",
  name,
  subject,
  title,
  docId: null,
  status: "completed" as const,
});

describe("toolLabel", () => {
  it("says what Lydie's tools do, with what they are about", () => {
    expect(toolLabel(tool("create_doc", "Trip to Lisbon"))).toBe("Writing “Trip to Lisbon”");
    expect(toolLabel(tool("create_doc"))).toBe("Writing");
    expect(toolLabel(tool("search", "invoices"))).toBe("Searching for “invoices”");
    // A call that names its page by id reads with the page's title, once it is known.
    expect(toolLabel(tool("fetch_doc"))).toBe("Reading");
    expect(toolLabel(tool("fetch_doc"), "Groceries")).toBe("Reading “Groceries”");
    expect(toolLabel(tool("update_doc"), "Groceries")).toBe("Editing “Groceries”");
  });

  it("keeps the agent's own title for anything else", () => {
    expect(toolLabel(tool("Bash", null, "Run ls"))).toBe("Run ls");
    expect(toolLabel(tool(null, null, "Read a file"))).toBe("Read a file");
  });
});

describe("a turn's lines", () => {
  const state = {
    status: "working" as const,
    tools: [tool("search", "rent"), tool("fetch_doc")],
    turn: { startedAt: 1000, endedAt: 15_400 },
  };

  it("names the step it is on while it works", () => {
    const reading = { ...tool("fetch_doc"), status: "in_progress" as const };
    expect(workingLabel({ ...state, tools: [reading] } as never, "Claude Code", "Rent")).toBe(
      "Reading “Rent”",
    );
    // Its last step is over: it is thinking again.
    expect(workingLabel({ ...state } as never, "Claude Code")).toBe("Thinking");
    expect(workingLabel({ ...state, tools: [] } as never, "Claude Code")).toBe("Thinking");
    expect(workingLabel({ ...state, status: "starting" } as never, "Claude Code")).toBe(
      "Starting Claude Code",
    );
  });

  it("sums the turn up once it is over", () => {
    expect(workedLabel(state)).toBe("Worked for 14 s · 2 steps");
    expect(workedLabel({ tools: [tool("search")], turn: { startedAt: 0, endedAt: null } })).toBe(
      "Working · 1 step",
    );
  });

  it("formats durations", () => {
    expect(formatDuration(300)).toBe("1 s");
    expect(formatDuration(75_000)).toBe("1 min 15 s");
  });
});
