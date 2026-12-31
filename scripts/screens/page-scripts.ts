// The sheets around Home: a page's menu, where to move it, the trash and search.
import type {
  MovePageAction,
  MovePageState,
  PageMenuAction,
  PageMenuState,
  SearchAction,
  SearchState,
  Step,
  TrashAction,
  TrashState,
} from "@lydie/contract/screens";

import {
  asChange,
  change,
  lives,
  member,
  namesOf,
  page,
  pageIds,
  run,
  sync,
  teamspace,
  WORKSPACE,
  writtenScript,
} from "./written.ts";
import type { WrittenScript } from "./written.ts";

const P = pageIds("Trip", "Packing", "Tent", "Ideas", "Diary", "Handbook", "Holidays", "Costs");
const names = namesOf(P);
const T = { design: "t-design", general: "t-general" };
const local = { me: null, hosted: false, webUrl: null };
const hosted = { me: "u1", hosted: true, webUrl: "https://notes.example" };
const full: Step = { do: "fail", what: "writes", message: "The disk is full" };

const workspace = [
  sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" }),
  teamspace(T.general, "General", true),
  teamspace(T.design, "Design"),
  member(T.general, "u1"),
  member(T.design, "u1"),
];

// ---

export function readPageMenu(state: PageMenuState): string[] {
  const { phase, title, section, above, favorite, actions } = state;
  return [
    [...(section ? [section] : []), ...above.map((crumb) => crumb.title), title].join(" / ") +
      (favorite ? " ★" : ""),
    ...(phase === "ready" ? [] : [`(${phase})`]),
    ...actions.map((action) => action.title),
  ];
}

const menu = (action: PageMenuAction): Step => ({ do: "dispatch", action });
const choose = (action: Extract<PageMenuAction, { type: "choose" }>["action"]) =>
  menu({ type: "choose", action });
const EVERY = [
  "Open",
  "New page inside",
  "Rename",
  "Add to favorites",
  "Move to…",
  "Move to trash",
];
const starred = (lines: string[]) =>
  lines.map((line) => (line === "Add to favorites" ? "Remove from favorites" : line));

export const pageMenuScripts: WrittenScript[] = [
  writtenScript("pageMenu", "local", "where a page is, its name and star, and a page made in it", {
    context: local,
    names,
    open: P.Packing,
    seed: [page(P.Trip, "Trip"), page(P.Packing, "Packing", P.Trip)],
    start: ["Trip / Packing", ...EVERY],
    steps: [
      [choose("open"), undefined, ["openPage Packing"]],
      [menu({ type: "goUp", page: P.Trip }), undefined, ["goUp Trip"]],
      [choose("favorite"), ["Trip / Packing ★", ...starred(EVERY)]],
      [choose("favorite"), ["Trip / Packing", ...EVERY]],
      [choose("rename"), undefined, ["askName Packing"]],
      [menu({ type: "rename", title: " Packing " })],
      [menu({ type: "rename", title: "Bags" }), ["Trip / Bags", ...EVERY]],
      [menu({ type: "rename", title: "  " }), ["Trip / Untitled", ...EVERY]],
      // Nobody means to keep that name.
      [choose("rename"), undefined, ["askName "]],
      [choose("move"), undefined, ["movePage Packing"]],
      [choose("new-inside"), undefined, ["openPage new page 1 isNew"]],
    ],
  }),
  writtenScript(
    "pageMenu",
    "trash",
    "an empty page goes at once, one with something in it is asked about",
    {
      context: local,
      names,
      open: P.Trip,
      seed: [page(P.Trip, "Trip")],
      start: ["Trip", ...EVERY],
      steps: [
        [choose("trash"), ["Trip", "(gone)"], ["trashed Moved “Trip” to trash Undo"]],
        [menu({ type: "undo" }), ["Trip", ...EVERY]],
        [asChange(page(P.Packing, "Packing", P.Trip))],
        [
          choose("trash"),
          undefined,
          [
            "confirm Move “Trip” to the trash? Move to trash destructive: You can restore it from the trash.",
          ],
        ],
        [menu({ type: "answer", ask: "1", yes: false })],
        [change("doc.delete", { id: P.Packing })],
        [change("doc.updateBody", { id: P.Trip, markdown: "Bring socks\n" })],
        [
          choose("trash"),
          undefined,
          [
            "confirm Move “Trip” to the trash? Move to trash destructive: You can restore it from the trash.",
          ],
        ],
        [
          menu({ type: "answer", ask: "2", yes: true }),
          ["Trip", "(gone)"],
          ["trashed Moved “Trip” to trash Undo"],
        ],
        [change("doc.purge", { id: P.Trip }), ["", "(gone)"]],
        [
          menu({ type: "undo" }),
          undefined,
          ["toast error Could not restore the page: It is no longer here."],
        ],
      ],
    },
  ),
  writtenScript(
    "pageMenu",
    "collection",
    "a page made in a collection is a row of the view open there",
    {
      context: local,
      names,
      open: P.Ideas,
      seed: [
        run("database.create", { workspaceId: WORKSPACE, id: P.Ideas, title: "Tasks" }),
        page(P.Trip, "Trip"),
      ],
      start: ["Tasks", ...EVERY],
      steps: [
        [choose("new-inside"), undefined, ["openPage new page 1 isNew"]],
        [
          choose("trash"),
          undefined,
          [
            "confirm Move “Tasks” to the trash? Move to trash destructive: You can restore it from the trash.",
          ],
        ],
      ],
    },
  ),
  writtenScript("pageMenu", "row", "a row of a collection can be duplicated", {
    context: local,
    names,
    open: P.Tent,
    seed: [
      run("database.create", { workspaceId: WORKSPACE, id: P.Ideas, title: "Tasks" }),
      run("database.createRow", { databaseId: P.Ideas, id: P.Tent, title: "Buy a tent" }),
    ],
    start: [
      "Tasks / Buy a tent",
      "Open",
      "New page inside",
      "Rename",
      "Duplicate",
      "Add to favorites",
      "Move to…",
      "Move to trash",
    ],
    steps: [[choose("duplicate"), undefined, ["done", "toast success Duplicated"]]],
  }),
  writtenScript("pageMenu", "trash-late", "a page brought back after its toast has gone", {
    context: local,
    names,
    open: P.Trip,
    seed: [page(P.Trip, "Trip")],
    start: ["Trip", ...EVERY],
    steps: [
      [choose("trash"), ["Trip", "(gone)"], ["trashed Moved “Trip” to trash Undo"]],
      // The toast goes and nothing happens. A screen reader's stays longer, so its button still does it.
      [{ do: "wait", ms: 6000 }],
      [menu({ type: "undo" }), ["Trip", ...EVERY]],
      [menu({ type: "undo" })],
    ],
  }),
  writtenScript("pageMenu", "hosted", "what this person's access allows, and a link to the page", {
    context: hosted,
    names,
    open: P.Handbook,
    seed: [
      ...workspace,
      page(P.Handbook, "Handbook"),
      ...lives(P.Handbook, { teamspace: T.general }),
    ],
    start: ["General / Handbook", ...linked(EVERY)],
    steps: [
      [
        choose("copy-link"),
        undefined,
        [
          `copy https://notes.example/w/acme/d/handbook-${P.Handbook.replaceAll("-", "")} Link copied Could not copy the link`,
          "haptic success",
          "done",
        ],
      ],
      [
        asChange(lives(P.Handbook, { teamspace: T.general }, "view")[1]!),
        ["General / Handbook", "Open", "Add to favorites", "Copy link"],
      ],
      [choose("favorite"), ["General / Handbook ★", "Open", "Remove from favorites", "Copy link"]],
    ],
  }),
  writtenScript("pageMenu", "unsent", "a page the server does not know yet is the person's own", {
    context: hosted,
    names,
    open: P.Diary,
    seed: [...workspace, page(P.Diary, "Diary")],
    start: ["Private / Diary", ...linked(EVERY)],
    steps: [],
  }),
  writtenScript("pageMenu", "failures", "what cannot be done is said, and nothing changes", {
    context: local,
    names,
    open: P.Trip,
    seed: [page(P.Trip, "Trip")],
    before: [full],
    start: ["Trip", ...EVERY],
    steps: [
      [
        choose("favorite"),
        undefined,
        ["toast error Could not change your favorites: The disk is full"],
      ],
      [
        menu({ type: "rename", title: "Tour" }),
        undefined,
        ["toast error Could not rename the page: The disk is full"],
      ],
      [choose("new-inside"), undefined, ["toast error Could not make a page: The disk is full"]],
      [
        choose("trash"),
        undefined,
        ["toast error Could not move the page to the trash: The disk is full"],
      ],
    ],
  }),
];

function linked(actions: string[]): string[] {
  return actions.flatMap((title) => (title === "Move to trash" ? ["Copy link", title] : [title]));
}

// ---

// ✓: where the page is now; -Trip- cannot be picked.
export function readMovePage(state: MovePageState): string[] {
  const { phase, moving, search, sections, found, message, retry } = state;
  const busy = moving ? ["…"] : [];
  if (search || sections.length === 0)
    return [
      ...busy,
      `? ${search}${search || phase === "ready" ? "" : ` (${phase})`}`,
      ...found.map((hit) => (hit.where ? `${hit.title} (${hit.where})` : hit.title)),
      ...(message ? [`(${message})`] : []),
      ...(retry ? [`<${retry}>`] : []),
    ];
  return [
    ...busy,
    ...sections.flatMap((section) => [
      ...(section.title ? [`# ${section.title}${section.collapsed ? " ▸" : ""}`] : []),
      ...(section.top ? [`${section.top.label}${section.top.selected ? " ✓" : ""}`] : []),
      ...section.entries.map((entry) => {
        const indent = "  ".repeat(entry.depth);
        if (entry.kind === "more") return `${indent}(more)`;
        const mark = entry.expanded === null ? "" : entry.expanded ? " ▾" : " ▸";
        return `${indent}${entry.disabled ? `-${entry.title}-` : entry.title}${mark}`;
      }),
    ]),
  ];
}

const move = (action: MovePageAction): Step => ({ do: "dispatch", action });

const TOPS = [
  "# Design",
  "Top level",
  "# General",
  "Top level",
  "# Private",
  "Top level ✓",
  "-Diary-",
];

const IN_DESIGN = [
  "# Design",
  "Top level ✓",
  "-Diary-",
  "# General",
  "Top level",
  "# Private",
  "Top level",
];
const nested = [
  page(P.Trip, "Trip"),
  page(P.Diary, "Diary", P.Trip),
  page(P.Packing, "Packing", P.Trip),
  page(P.Tent, "Tent", P.Trip),
  page(P.Ideas, "Ideas"),
];
const IN_TRIP = ["Top level", "Trip ▾", "  Diary", "  -Packing-", "  Tent", "Ideas"];

export const movePageScripts: WrittenScript[] = [
  writtenScript("movePage", "local", "to another page, the top level, and nowhere else", {
    context: local,
    names,
    open: P.Packing,
    kept: { expanded: [P.Trip, P.Packing] },
    seed: [
      page(P.Trip, "Trip"),
      page(P.Packing, "Packing", P.Trip),
      page(P.Tent, "Tent", P.Packing),
      page(P.Ideas, "Ideas"),
      run("database.create", {
        workspaceId: WORKSPACE,
        id: P.Costs,
        title: "Costs",
      }),
    ],
    // Open where Home is, but the page itself: it cannot go into what is in it.
    start: ["Top level", "Trip ▾", "  -Packing-", "Ideas", "Costs"],
    steps: [
      [move({ type: "pickPage", page: P.Trip }), undefined, ["close"]],
      [move({ type: "togglePage", page: P.Trip }), ["Top level", "Trip ▸", "Ideas", "Costs"]],
      [
        move({ type: "pickPage", page: P.Ideas }),
        ["Top level", "Trip", "Ideas ▸", "Costs"],
        ["toast success Moved to Ideas [Undo 1]", "close"],
      ],
      [
        move({ type: "pickTop", section: "documents" }),
        ["Top level ✓", "Trip", "Ideas", "Costs", "-Packing-"],
        ["toast success Moved to the top level [Undo 2]", "close"],
      ],
      [move({ type: "pickTop", section: "documents" }), undefined, ["close"]],
      [full],
      // It stays, to pick another place.
      [
        move({ type: "pickPage", page: P.Trip }),
        undefined,
        ["toast error Could not move the page: The disk is full"],
      ],
    ],
  }),
  writtenScript("movePage", "search", "found by name, without the page and what is in it", {
    context: local,
    names,
    open: P.Trip,
    seed: [
      page(P.Trip, "Trip list"),
      page(P.Packing, "Packing list", P.Trip),
      page(P.Ideas, "List of ideas"),
      page(P.Tent, "Shopping list", P.Ideas),
      run("database.create", {
        workspaceId: WORKSPACE,
        id: P.Costs,
        title: "Cost list",
      }),
    ],
    start: ["Top level ✓", "-Trip list-", "List of ideas ▸", "Cost list"],
    steps: [
      [
        move({ type: "search", text: " list " }),
        ["? list", "Shopping list (List of ideas)", "Cost list", "List of ideas"],
      ],
      [move({ type: "search", text: "zebra" }), ["? zebra", "(No pages match “zebra”)"]],
      [
        move({ type: "search", text: "" }),
        ["Top level ✓", "-Trip list-", "List of ideas ▸", "Cost list"],
      ],
      [move({ type: "search", text: "shopping" }), ["? shopping", "Shopping list (List of ideas)"]],
      [
        move({ type: "pickPage", page: P.Tent }),
        ["? shopping", "Shopping list (List of ideas)"],
        ["toast success Moved to Shopping list [Undo 1]", "close"],
      ],
      [{ do: "fail", what: "pages", message: "The file is damaged" }],
      [
        move({ type: "search", text: "ideas" }),
        ["? ideas", "(The search did not work. The file is damaged)", "<Try again>"],
      ],
      [{ do: "release" }],
      [move({ type: "retry" }), ["? ideas", "List of ideas"]],
    ],
  }),
  writtenScript("movePage", "sections", "to another section, which asks when other people see it", {
    context: hosted,
    names,
    open: P.Diary,
    seed: [
      ...workspace,
      page(P.Handbook, "Handbook"),
      ...lives(P.Handbook, { teamspace: T.general }),
      page(P.Diary, "Diary"),
      ...lives(P.Diary, { owner: "u1" }),
      page(P.Ideas, "Ideas"),
      ...lives(P.Ideas, { owner: "u2" }, "view"),
    ],
    start: [
      "# Design",
      "Top level",
      "# General",
      "Top level",
      "Handbook",
      "# Private",
      "Top level ✓",
      "-Diary-",
      "# Shared with you",
      "Ideas",
    ],
    steps: [
      [
        move({ type: "toggleSection", section: T.general }),
        [
          "# Design",
          "Top level",
          "# General ▸",
          "# Private",
          "Top level ✓",
          "-Diary-",
          "# Shared with you",
          "Ideas",
        ],
      ],
      [move({ type: "pickTop", section: "private" }), undefined, ["close"]],
      [
        move({ type: "pickTop", section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [move({ type: "answer", ask: "1", yes: false })],
      [
        move({ type: "pickPage", page: P.Ideas }),
        undefined,
        ["toast error Could not move the page: You can view that page but not add to it."],
      ],
      [
        move({ type: "pickTop", section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [
        move({ type: "answer", ask: "2", yes: true }),
        undefined,
        ["toast success Moved to Design [Undo 1]", "close"],
      ],
    ],
  }),
  writtenScript("movePage", "slow", "one move at a time", {
    context: hosted,
    names,
    open: P.Diary,
    seed: [...workspace, page(P.Diary, "Diary"), ...lives(P.Diary, { owner: "u1" })],
    start: TOPS,
    steps: [
      [
        move({ type: "pickTop", section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [{ do: "hold", what: "server" }],
      [move({ type: "answer", ask: "1", yes: true }), ["…", ...TOPS]],
      [move({ type: "pickTop", section: T.general })],
      [{ do: "release" }, TOPS, ["toast success Moved to Design [Undo 1]", "close"]],
    ],
  }),
  writtenScript("movePage", "undo", "put back where it was, and not what was done after it", {
    context: local,
    names,
    open: P.Packing,
    kept: { expanded: [P.Trip, P.Packing] },
    seed: nested,
    start: IN_TRIP,
    steps: [
      [
        move({ type: "pickPage", page: P.Ideas }),
        ["Top level", "Trip ▾", "  Diary", "  Tent", "Ideas ▸"],
        ["toast success Moved to Ideas [Undo 1]", "close"],
      ],
      // Between the same two as before.
      [move({ type: "undoStep", step: "1" }), IN_TRIP],
      [move({ type: "undoStep", step: "1" })],
      [
        move({ type: "pickTop", section: "documents" }),
        ["Top level ✓", "Trip ▾", "  Diary", "  Tent", "Ideas", "-Packing-"],
        ["toast success Moved to the top level [Undo 2]", "close"],
      ],
      // The toast goes and nothing happens. A screen reader's stays longer, so its button still does it.
      [{ do: "wait", ms: 6000 }],
      [
        change("doc.rename", { id: P.Ideas, title: "Plans" }),
        ["Top level ✓", "Trip ▾", "  Diary", "  Tent", "Plans", "-Packing-"],
      ],
      [
        move({ type: "undoStep", step: "2" }),
        IN_TRIP.map((line) => (line === "Ideas" ? "Plans" : line)),
      ],
    ],
  }),
  writtenScript("movePage", "undo-refused", "a page someone else has moved on stays there", {
    context: local,
    names,
    open: P.Packing,
    kept: { expanded: [P.Trip, P.Packing] },
    seed: nested,
    start: IN_TRIP,
    steps: [
      [
        move({ type: "pickPage", page: P.Ideas }),
        ["Top level", "Trip ▾", "  Diary", "  Tent", "Ideas ▸"],
        ["toast success Moved to Ideas [Undo 1]", "close"],
      ],
      [
        change("doc.move", { id: P.Packing, parentId: null }),
        ["Top level ✓", "Trip ▾", "  Diary", "  Tent", "Ideas", "-Packing-"],
      ],
      [
        move({ type: "undoStep", step: "1" }),
        undefined,
        ["toast error Could not undo: Its place was changed again since."],
      ],
    ],
  }),
  writtenScript("movePage", "sections-undo", "back from another section, by the server", {
    context: hosted,
    names,
    open: P.Diary,
    seed: [...workspace, page(P.Diary, "Diary"), ...lives(P.Diary, { owner: "u1" })],
    start: TOPS,
    steps: [
      [
        move({ type: "pickTop", section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [
        move({ type: "answer", ask: "1", yes: true }),
        undefined,
        ["toast success Moved to Design [Undo 1]", "close"],
      ],
      [asChange(lives(P.Diary, { teamspace: T.design })[0]!), IN_DESIGN],
      // The toast goes and nothing happens. A screen reader's stays longer, so its button still does it.
      [{ do: "wait", ms: 6000 }],
      // Nobody is asked again. Sync says later that it is back.
      [move({ type: "undoStep", step: "1" })],
      [move({ type: "undoStep", step: "1" })],
      [asChange(lives(P.Diary, { owner: "u1" })[0]!), TOPS],
      [
        move({ type: "pickTop", section: T.general }),
        undefined,
        ["confirm Everyone in General will see this page Move: The pages inside it move with it."],
      ],
      [
        move({ type: "answer", ask: "2", yes: true }),
        undefined,
        ["toast success Moved to General [Undo 2]", "close"],
      ],
      [{ do: "fail", what: "server", message: "Offline" }],
      [move({ type: "undoStep", step: "2" }), undefined, ["toast error Could not undo: Offline."]],
    ],
  }),
  writtenScript("movePage", "sections-refused", "nor from a section someone else has put it in", {
    context: hosted,
    names,
    open: P.Diary,
    seed: [...workspace, page(P.Diary, "Diary"), ...lives(P.Diary, { owner: "u1" })],
    start: TOPS,
    steps: [
      [
        move({ type: "pickTop", section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [
        move({ type: "answer", ask: "1", yes: true }),
        undefined,
        ["toast success Moved to Design [Undo 1]", "close"],
      ],
      [
        asChange(lives(P.Diary, { teamspace: T.general })[0]!),
        ["# Design", "Top level", "# General", "Top level ✓", "-Diary-", "# Private", "Top level"],
      ],
      [
        move({ type: "undoStep", step: "1" }),
        undefined,
        ["toast error Could not undo: Its place was changed again since."],
      ],
    ],
  }),
];

// ---

export function readTrash(state: TrashState): string[] {
  const { phase, message, retry, detail, busy, canEmpty, entries } = state;
  return [
    `Trash${canEmpty ? " [empty]" : ""}${busy ? " …" : ""}`,
    ...(phase === "loading" ? ["(loading)"] : []),
    ...(message ? [message] : []),
    ...(retry ? [`<${retry}>`] : []),
    ...(detail ? [`(${detail})`] : []),
    ...entries.map(
      (entry) =>
        `${entry.title}: ${entry.detail}${entry.canRestore ? " [restore]" : ""}${entry.canDelete ? " [delete]" : ""}`,
    ),
  ];
}

const trash = (action: TrashAction): Step => ({ do: "dispatch", action });
const emptyTrash = [
  "Trash",
  "The trash is empty",
  "(Deleted documents stay here until you delete them forever.)",
];
const RETENTION = "(Pages in the trash are deleted forever after 30\u00a0days.)";

export const trashScripts: WrittenScript[] = [
  writtenScript("trash", "local", "what went together is one entry, restored or deleted for good", {
    context: local,
    names,
    seed: [
      page(P.Trip, "Trip"),
      page(P.Packing, "Packing", P.Trip),
      page(P.Ideas, "Ideas"),
      run("doc.delete", { id: P.Trip }),
    ],
    start: ["Trash [empty]", "Trip: Deleted Jan 5, with 1 inside [restore] [delete]"],
    steps: [
      // It is read when it is looked at, not as the store changes.
      [change("doc.delete", { id: P.Ideas })],
      [
        trash({ type: "refresh" }),
        [
          "Trash [empty]",
          "Trip: Deleted Jan 5, with 1 inside [restore] [delete]",
          "Ideas: Deleted Jan 5 [restore] [delete]",
        ],
      ],
      [
        trash({ type: "restore", entry: `document:${P.Trip}` }),
        ["Trash [empty]", "Ideas: Deleted Jan 5 [restore] [delete]"],
        ["openPage Trip"],
      ],
      [
        trash({ type: "delete", entry: `document:${P.Ideas}` }),
        undefined,
        ["confirm Delete “Ideas” forever? Delete forever destructive: This cannot be undone."],
      ],
      [trash({ type: "answer", ask: "1", yes: false })],
      [
        trash({ type: "delete", entry: `document:${P.Ideas}` }),
        undefined,
        ["confirm Delete “Ideas” forever? Delete forever destructive: This cannot be undone."],
      ],
      [trash({ type: "answer", ask: "2", yes: true }), emptyTrash],
    ],
  }),
  writtenScript("trash", "empty", "all of it at once, one thing at a time, and a refusal", {
    context: local,
    names,
    seed: [
      page(P.Trip, "Trip"),
      page(P.Ideas, "Ideas"),
      run("doc.delete", { id: P.Trip }),
      run("doc.delete", { id: P.Ideas }),
    ],
    start: [
      "Trash [empty]",
      "Trip: Deleted Jan 5 [restore] [delete]",
      "Ideas: Deleted Jan 5 [restore] [delete]",
    ],
    steps: [
      [full],
      [
        trash({ type: "restore", entry: `document:${P.Trip}` }),
        undefined,
        ["toast error That did not work: The disk is full"],
      ],
      [{ do: "release" }],
      [
        trash({ type: "empty" }),
        undefined,
        ["confirm Empty the trash? Empty trash destructive: 2 items will be deleted forever."],
      ],
      [{ do: "hold", what: "writes" }],
      [
        trash({ type: "answer", ask: "1", yes: true }),
        [
          "Trash [empty] …",
          "Trip: Deleted Jan 5 [restore] [delete]",
          "Ideas: Deleted Jan 5 [restore] [delete]",
        ],
      ],
      [trash({ type: "restore", entry: `document:${P.Trip}` })],
      [{ do: "release" }, emptyTrash],
    ],
  }),
  writtenScript("trash", "hosted", "what each page's access allows, and how long they stay", {
    context: hosted,
    names,
    seed: [
      ...workspace,
      page(P.Handbook, "Handbook"),
      ...lives(P.Handbook, { teamspace: T.general }, "view"),
      page(P.Ideas, "Ideas"),
      ...lives(P.Ideas, { teamspace: T.general }, "edit"),
      page(P.Diary, "Diary"),
      ...lives(P.Diary, { owner: "u1" }),
      page(P.Trip, "Trip"),
      ...[P.Handbook, P.Ideas, P.Diary, P.Trip].map((id) => run("doc.delete", { id })),
    ],
    start: [
      "Trash",
      RETENTION,
      "Trip: Deleted Jan 5 [restore] [delete]",
      "Ideas: Deleted Jan 5 [restore]",
      "Diary: Deleted Jan 5 [restore] [delete]",
      "Handbook: Deleted Jan 5",
    ],
    steps: [],
  }),
  writtenScript("trash", "failed", "a trash that cannot be read, and can again", {
    context: local,
    names,
    seed: [page(P.Trip, "Trip"), run("doc.delete", { id: P.Trip })],
    before: [{ do: "fail", what: "pages", message: "The file is damaged" }],
    start: ["Trash", "The trash could not be read. The file is damaged", "<Try again>"],
    steps: [
      [{ do: "release" }],
      [trash({ type: "refresh" }), ["Trash [empty]", "Trip: Deleted Jan 5 [restore] [delete]"]],
    ],
  }),
  writtenScript("trash", "loading", "nothing said until it is read", {
    context: hosted,
    names,
    seed: workspace,
    before: [{ do: "hold", what: "pages" }],
    start: ["Trash", "(loading)"],
    steps: [[{ do: "release" }, ["Trash", "The trash is empty", RETENTION]]],
  }),
];

// ---

export function readSearch(state: SearchState): string[] {
  const { text, phase, heading, hits, message, retry, create } = state;
  return [
    `? ${text}${phase === "loading" ? " …" : ""}`,
    ...(heading ? [`# ${heading}`] : []),
    ...hits.map((hit) =>
      [
        hit.title,
        ...(hit.where ? [`(${hit.where})`] : []),
        ...(hit.snippet.length > 0
          ? [hit.snippet.map((part) => (part.marked ? `*${part.text}*` : part.text)).join("")]
          : []),
      ].join(" "),
    ),
    ...(message ? [`(${message})`] : []),
    ...(retry ? [`<${retry}>`] : []),
    ...(create ? [`[${create}]`] : []),
  ];
}

const find = (action: SearchAction): Step => ({ do: "dispatch", action });
const type = (text: string) => find({ type: "search", text });
const hit = (id: string, title: string, snippet: string) => ({ id, title, snippet, score: 1 });
const answered: Step = { do: "wait", ms: 200 };

export const searchScripts: WrittenScript[] = [
  writtenScript(
    "search",
    "local",
    "the pages to go back to, titles and texts, and a page made of the word",
    {
      context: local,
      names,
      kept: { opened: [{ id: P.Packing, at: 1 }] },
      seed: [
        page(P.Trip, "Trip"),
        page(P.Packing, "Packing", P.Trip, { markdown: "Warm socks and a tent\n" }),
        page(P.Tent, "Tent"),
      ],
      start: ["? ", "# Jump back in", "Packing (Trip)", "Tent", "Trip"],
      steps: [
        [type(" tent "), ["? tent", "Tent", "Packing (Trip) Warm socks and a *tent*"]],
        [find({ type: "pressPage", page: P.Tent }), undefined, ["preparePage Tent"]],
        [find({ type: "openPage", page: P.Tent }), undefined, ["openPage Tent"]],
        [type("zebra"), ["? zebra", "(No pages match “zebra”)", "[New page “zebra”]"]],
        [
          find({ type: "createPage" }),
          undefined,
          ["haptic selection", "openPage new page 1 isNew"],
        ],
      ],
    },
  ),
  writtenScript("search", "hosted", "what the server finds comes under what is there", {
    context: hosted,
    names,
    server: {
      search: {
        rhubarb: [
          hit(P.Tent, "Shopping", "Buy <mark>rhubarb</mark> and oats"),
          hit(P.Diary, "Rhubarb pie", "<mark>Rhubarb</mark> pie"),
        ],
        "rhubarb p": [],
      },
    },
    seed: [
      ...workspace,
      page(P.Handbook, "Recipes"),
      ...lives(P.Handbook, { teamspace: T.general }),
      page(P.Diary, "Rhubarb pie", P.Handbook),
      ...lives(P.Diary, { teamspace: T.general }),
    ],
    start: ["? ", "# Jump back in", "Recipes (General)", "Rhubarb pie (Recipes)"],
    steps: [
      [type("rhubarb"), ["? rhubarb …", "Rhubarb pie (Recipes)", "(Searching text…)"]],
      // A page that is not on this device says nothing of where it is.
      [answered, ["? rhubarb", "Rhubarb pie (Recipes)", "Shopping Buy *rhubarb* and oats"]],
      [type("rhubarb p"), ["? rhubarb p …", "Rhubarb pie (Recipes)", "(Searching text…)"]],
      // Typed on: only what the person stops at goes to the server.
      [type("zebra"), ["? zebra …", "(Searching text…)"]],
      [answered, ["? zebra", "(No pages match “zebra”)", "[New page “zebra”]"]],
    ],
  }),
  writtenScript(
    "search",
    "offline",
    "without the server the titles stand, and it can be tried again",
    {
      context: hosted,
      names,
      server: { search: { trip: [hit(P.Tent, "Shopping", "for the <mark>trip</mark>")] } },
      seed: [...workspace, page(P.Trip, "Trip"), ...lives(P.Trip, { owner: "u1" })],
      start: ["? ", "# Jump back in", "Trip (Private)"],
      steps: [
        [{ do: "fail", what: "server", message: "Offline" }],
        [type("trip"), ["? trip …", "Trip (Private)", "(Searching text…)"]],
        [
          answered,
          [
            "? trip",
            "Trip (Private)",
            "(Only what is on this device was searched. Offline)",
            "<Try again>",
          ],
        ],
        [type("zebra"), ["? zebra …", "(Searching text…)"]],
        // Nobody knows yet that there is none.
        [
          answered,
          [
            "? zebra",
            "(Only what is on this device was searched. Offline)",
            "<Try again>",
            "[New page “zebra”]",
          ],
        ],
        [type("trip"), ["? trip …", "Trip (Private)", "(Searching text…)"]],
        [
          answered,
          [
            "? trip",
            "Trip (Private)",
            "(Only what is on this device was searched. Offline)",
            "<Try again>",
          ],
        ],
        [{ do: "release" }],
        [find({ type: "retry" }), ["? trip …", "Trip (Private)", "(Searching text…)"]],
        [answered, ["? trip", "Trip (Private)", "Shopping for the *trip*"]],
        [find({ type: "retry" })],
      ],
    },
  ),
  writtenScript("search", "failed", "a search that did not work says so, and works again", {
    context: local,
    names,
    seed: [page(P.Trip, "Trip"), page(P.Ideas, "Ideas")],
    start: ["? ", "# Jump back in", "Ideas", "Trip"],
    steps: [
      [{ do: "fail", what: "pages", message: "The file is damaged" }],
      [type("trip"), ["? trip", "(The search did not work. The file is damaged)", "<Try again>"]],
      [type(""), ["? ", "(The search did not work. The file is damaged)", "<Try again>"]],
      [{ do: "release" }],
      [find({ type: "retry" }), ["? ", "# Jump back in", "Ideas", "Trip"]],
    ],
  }),
  writtenScript("search", "slow", "the answer before stays until the next one is there", {
    context: local,
    names,
    seed: [page(P.Trip, "Trip"), page(P.Ideas, "Ideas")],
    before: [{ do: "hold", what: "pages" }],
    start: ["?  …"],
    steps: [
      [{ do: "release" }, ["? ", "# Jump back in", "Ideas", "Trip"]],
      [type("trip"), ["? trip", "Trip"]],
      [{ do: "hold", what: "pages" }],
      [type("ideas"), ["? ideas …", "Trip"]],
      [{ do: "release" }, ["? ideas", "Ideas"]],
    ],
  }),
];
