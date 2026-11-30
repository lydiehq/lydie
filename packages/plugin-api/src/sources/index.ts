// "@lydie/plugin-api/sources": connectors that fill a collection from somewhere else (a feed, a
// lookup), and the one engine that writes what they read. Shared code for the built-in
// connectors; see ./types.ts for the model (ownership, matching by Link, never deleting).
export * from "./types.ts";
export * from "./sync.ts";
export * from "./feeds.ts";
