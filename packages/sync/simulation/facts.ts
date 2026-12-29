// What must be true once everyone is online and quiet, whatever happened before. The checks (run.ts,
// device.ts) say how a run broke one of these, by a kind; each kind belongs to one fact.

// Text the core has had for this long is on the disk, unless the disk refused it. `flushMs` of
// src/collab/collab.ts, and the time a busy disk takes.
export const SURVIVES_MS = 1_500;
// Everyone is back, signed in and online: how long until nothing may be left to send.
export const QUIET_MS = 3 * 60_000;

export const FACTS = {
  together: "Every copy holds the same pages, titles and text, and only what its person may see.",
  kept: `Nothing a person typed or did and saw accepted is lost, whatever was killed, full or offline in between. Text the core has had for ${SURVIVES_MS} ms survives a kill.`,
  sent: "Nothing is left unsent while online and idle, without a restart or another edit.",
  once: "What a person did happens once, and a refusal is told once.",
  undo: "An undo never replaces what someone else wrote later.",
  closed: "No timer, socket, request or write outlives close, and the app does close.",
  heard: "No error goes unheard.",
  calm: "An expired token alone, or a download that broke once, is never told to the person.",
} as const;

export const KINDS = {
  "a row is missing": "together",
  "a row differs": "together",
  "a row is left over": "together",
  "a page does not open": "together",
  "a page's text differs": "together",
  "stuck signed out": "together",
  "an error that stays with nothing to send": "together",
  stuck: "together",
  "typed text is lost": "kept",
  "a change was lost": "kept",
  "a file was not sent": "kept",
  "a change waits": "sent",
  "stuck with a file": "sent",
  "text waits for a restart": "sent",
  "text is never sent": "sent",
  "something was made twice": "once",
  "a refusal is not told once": "once",
  "a refused file is not told": "once",
  "undo took back someone else's change": "undo",
  "a timer outlives the app": "closed",
  "a socket outlives the app": "closed",
  "a request outlives the app": "closed",
  "a write outlives the app": "closed",
  "the app does not close": "closed",
  "an error nobody waited for": "heard",
  "an error was caught": "heard",
  "a passing fault is told": "calm",
} as const satisfies Record<string, keyof typeof FACTS>;

export type Kind = keyof typeof KINDS;
export type Violation = { kind: Kind; detail: string };
