import { describe, expect, test } from "bun:test";

import type { Connection } from "./connections.ts";
import {
  destinationList,
  destinationText,
  folderDestinationId,
  isFolderDestinationId,
  pickDestination,
} from "./destinations.ts";

const studio: Connection = {
  id: "https://api.lydie.co#w1",
  apiUrl: "https://api.lydie.co",
  workspace: { id: "w1", name: "Studio", url: "https://app.lydie.co/studio" },
  auth: { kind: "key", token: "t" },
};
const local: Connection = {
  id: "http://localhost:4100#w2",
  apiUrl: "http://localhost:4100",
  workspace: { id: "w2", name: "", url: "" },
  auth: { kind: "key", token: "t" },
};
const notes = { id: "f1", name: "Notes", path: "~/Notes", open: true };
const work = { id: "f2", name: "Work", path: "~/Work", open: false };

describe("the Save to list", () => {
  test("cloud workspaces first, by name, then the app's folders in its order", () => {
    const list = destinationList([studio, local], [notes, work]);
    expect(list.map((d) => [d.kind, d.id, d.name, d.detail])).toEqual([
      ["cloud", studio.id, "Studio", "Lydie Cloud"],
      ["cloud", local.id, "Cloud workspace", "localhost:4100"],
      ["folder", "folder:f1", "Notes", "~/Notes"],
      ["folder", "folder:f2", "Work", "~/Work"],
    ]);
    expect(destinationText(list[0]!)).toBe("Studio · Lydie Cloud");
    expect(destinationText(list[2]!)).toMatch(/^Notes · folder on this (Mac|computer)$/);
  });

  test("the one saved to last, while it is offered; else the first", () => {
    const list = destinationList([studio], [notes, work]);
    expect(pickDestination(list, "folder:f2")?.name).toBe("Work");
    expect(pickDestination(list, studio.id)?.name).toBe("Studio");
    expect(pickDestination(list, "folder:gone")?.name).toBe("Studio");
    expect(pickDestination(destinationList([], [work]), null)?.name).toBe("Work");
    expect(pickDestination([], studio.id)).toBeNull();
  });

  test("folder ids never look like a connection's", () => {
    expect(isFolderDestinationId(folderDestinationId("abc"))).toBe(true);
    expect(isFolderDestinationId(studio.id)).toBe(false);
    expect(isFolderDestinationId(null)).toBe(false);
  });
});
