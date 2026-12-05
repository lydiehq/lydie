import { describe, expect, it } from "bun:test";

import { activityPathFor, actorsInActivityPath, appMark, appName } from "./actors.ts";

describe("apps", () => {
  it("names an app and finds its mark whatever its case", () => {
    expect(appName("claude-code")).toBe("Claude Code");
    expect(appName("my_tool")).toBe("My Tool");
    expect(appMark("Claude-Code")).toBe("claude");
    expect(appMark("chatgpt")).toBeNull();
  });
});

describe("activity paths", () => {
  it("round-trips actor refs, slashes and percent signs included", () => {
    const refs = ["u1", "agent:claude-code:s1:u1", "agent:x:a/b%2F:u1", "system:file-bridge"];
    const path = activityPathFor(refs);
    expect(path.split("/")).toHaveLength(refs.length + 1);
    expect(actorsInActivityPath(path)).toEqual(refs);
  });

  it("reads nothing from another path", () => {
    expect(actorsInActivityPath(null)).toEqual([]);
    expect(actorsInActivityPath("notion")).toEqual([]);
    expect(actorsInActivityPath("by/%E0")).toEqual([]);
  });
});
