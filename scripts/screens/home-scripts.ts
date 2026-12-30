import type { HomeAction, HomeState, Step } from "@lydie/contract/screens";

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

// Notes ▾ is open, ▸ closed; [] a collection; "# Private +" takes new pages; "> A, B" stand side by side.
export function readHome(state: HomeState): string[] {
  const { title, inbox, canSwitch, notice, phase, message, sections } = state;
  const about = [
    title,
    ...(inbox ? [`inbox${inbox.badge ? ` ${inbox.badge}` : ""}`] : []),
    ...(canSwitch ? ["workspaces"] : []),
  ].join(", ");
  return [
    about,
    ...(notice ? [`! ${notice.text}`] : []),
    ...(message ? [`(${phase}: ${message})`] : phase === "loading" ? ["(loading)"] : []),
    ...sections.flatMap((section) => [
      ...(section.title
        ? [`# ${section.title}${section.canAdd ? " +" : ""}${section.collapsed ? " ▸" : ""}`]
        : []),
      ...(section.kind === "jump" && section.entries.length > 0
        ? [`> ${section.entries.map((e) => (e.kind === "page" ? e.title : "")).join(", ")}`]
        : section.entries.map((entry) => {
            const indent = "  ".repeat(entry.depth);
            if (entry.kind === "more") return `${indent}(more)`;
            const mark = entry.expanded === null ? "" : entry.expanded ? " ▾" : " ▸";
            const kind = entry.page === "collection" ? " []" : "";
            return `${indent}${entry.icon ? `${entry.icon} ` : ""}${entry.title}${kind}${mark}`;
          })),
      ...(section.message ? [`(${section.message})`] : []),
    ]),
  ];
}

const P = pageIds("Trip", "Packing", "Tent", "Ideas", "Diary", "Handbook", "Holidays", "Forecast");
const names = namesOf(P);
const T = { design: "t-design", general: "t-general", sales: "t-sales" };

const local = { me: null, hosted: false, canSwitch: false, unread: null, sync: null };
const synced = {
  state: "synced",
  pendingOperations: 0,
  rejected: 0,
  outdated: false,
  awaitingFirstSync: false,
};
const hosted = { me: "u1", hosted: true, canSwitch: true, unread: 0, sync: synced };

const does = (action: HomeAction): Step => ({ do: "dispatch", action });
const wait = (ms: number): Step => ({ do: "wait", ms });

const trip = [page(P.Trip, "Trip"), page(P.Packing, "Packing", P.Trip), page(P.Ideas, "Ideas")];
const workspace = [
  sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" }),
  teamspace(T.general, "General", true),
  teamspace(T.design, "Design"),
  teamspace(T.sales, "Sales"),
  member(T.general, "u1"),
  member(T.design, "u1"),
  member(T.sales, "u2"),
];
const shared = [
  ...workspace,
  page(P.Handbook, "Handbook"),
  ...lives(P.Handbook, { teamspace: T.general }),
  page(P.Holidays, "Holidays", P.Handbook),
  ...lives(P.Holidays, { teamspace: T.general }),
  page(P.Diary, "Diary"),
  ...lives(P.Diary, { owner: "u1" }),
];

export const homeScripts: WrittenScript[] = [
  writtenScript("home", "local", "the notes on this device: one list, opened level by level", {
    context: local,
    names,
    seed: trip,
    start: ["Notes", "Trip ▸", "Ideas"],
    steps: [
      [does({ type: "togglePage", page: P.Trip }), ["Notes", "Trip ▾", "  Packing", "Ideas"]],
      // The first page in it: now it opens too.
      [asChange(page(P.Tent, "Tent", P.Packing)), ["Notes", "Trip ▾", "  Packing ▸", "Ideas"]],
      [
        does({ type: "togglePage", page: P.Packing }),
        ["Notes", "Trip ▾", "  Packing ▾", "    Tent", "Ideas"],
      ],
      [does({ type: "togglePage", page: P.Trip }), ["Notes", "Trip ▸", "Ideas"]],
      // What was open in it is open again.
      [
        does({ type: "togglePage", page: P.Trip }),
        ["Notes", "Trip ▾", "  Packing ▾", "    Tent", "Ideas"],
      ],
      [does({ type: "pressPage", page: P.Tent }), undefined, ["preparePage Tent"]],
      [does({ type: "openPage", page: P.Tent }), undefined, ["openPage Tent"]],
      [
        change("doc.rename", { id: P.Ideas, title: "Plans" }),
        ["Notes", "Trip ▾", "  Packing ▾", "    Tent", "Plans"],
      ],
      [
        does({ type: "newPage" }),
        ["Notes", "Untitled", "Trip ▾", "  Packing ▾", "    Tent", "Plans"],
        ["haptic selection", "openPage new page 1 isNew"],
      ],
      [does({ type: "openTrash" }), undefined, ["openTrash"]],
    ],
  }),
  writtenScript("home", "favorites", "favorites over the pages, which get a heading of their own", {
    context: local,
    names,
    seed: trip,
    start: ["Notes", "Trip ▸", "Ideas"],
    steps: [
      [
        change("favorite.add", { documentId: P.Packing }),
        ["Notes", "# Favorites", "Packing", "# Documents", "Trip ▸", "Ideas"],
      ],
      // A favorite does not open in place, whatever is in it.
      [
        change("favorite.add", { documentId: P.Trip }),
        ["Notes", "# Favorites", "Packing", "Trip", "# Documents", "Trip ▸", "Ideas"],
      ],
      [
        change("doc.delete", { id: P.Packing }),
        ["Notes", "# Favorites", "Trip", "# Documents", "Trip", "Ideas"],
      ],
      [
        change("doc.restore", { id: P.Packing }),
        ["Notes", "# Favorites", "Packing", "Trip", "# Documents", "Trip ▸", "Ideas"],
      ],
      [
        does({ type: "toggleSection", section: "favorites" }),
        ["Notes", "# Favorites ▸", "# Documents", "Trip ▸", "Ideas"],
      ],
      [
        does({ type: "toggleSection", section: "documents" }),
        ["Notes", "# Favorites ▸", "# Documents ▸"],
      ],
      // The heading leaves with the favorites, and the pages under it must not.
      [change("favorite.remove", { documentId: P.Packing })],
      [change("favorite.remove", { documentId: P.Trip }), ["Notes", "Trip ▸", "Ideas"]],
    ],
  }),
  writtenScript("home", "jump", "what was opened here first, filled up with what changed", {
    context: local,
    names,
    kept: { opened: [{ id: P.Trip, at: 1 }], collapsed: ["documents"] },
    seed: trip,
    start: ["Notes", "# Jump back in", "> Trip, Ideas, Packing", "# Documents ▸"],
    steps: [
      [
        does({ type: "toggleSection", section: "documents" }),
        ["Notes", "# Jump back in", "> Trip, Ideas, Packing", "# Documents", "Trip ▸", "Ideas"],
      ],
      [
        does({ type: "toggleSection", section: "jump" }),
        ["Notes", "# Jump back in ▸", "# Documents", "Trip ▸", "Ideas"],
      ],
      // Two pages are found as fast in the list itself.
      [change("doc.delete", { id: P.Ideas }), ["Notes", "Trip ▸"]],
    ],
  }),
  writtenScript(
    "home",
    "sections",
    "a hosted workspace, its pages where they live for this person",
    {
      context: hosted,
      names,
      kept: { expanded: [P.Handbook], collapsed: [T.design] },
      seed: [
        ...shared,
        page(P.Forecast, "Forecast"),
        ...lives(P.Forecast, { teamspace: T.sales }, "view"),
        page(P.Ideas, "Ideas"),
        ...lives(P.Ideas, { owner: "u2" }, "view"),
      ],
      start: [
        "Acme, inbox, workspaces",
        "# Design + ▸",
        "# General +",
        "Handbook ▾",
        "  Holidays",
        "# Private +",
        "Diary",
        "# Shared with you",
        "Forecast",
        "Ideas",
      ],
      steps: [
        [
          does({ type: "toggleSection", section: T.design }),
          [
            "Acme, inbox, workspaces",
            "# Design +",
            "(No pages yet)",
            "# General +",
            "Handbook ▾",
            "  Holidays",
            "# Private +",
            "Diary",
            "# Shared with you",
            "Forecast",
            "Ideas",
          ],
        ],
        // Shown there at once, though only the server can say that it is.
        [
          does({ type: "newPage", section: T.design }),
          [
            "Acme, inbox, workspaces",
            "# Design +",
            "Untitled",
            "# General +",
            "Handbook ▾",
            "  Holidays",
            "# Private +",
            "Diary",
            "# Shared with you",
            "Forecast",
            "Ideas",
          ],
          ["haptic selection", "openPage new page 1 isNew"],
        ],
        [
          does({ type: "newPage" }),
          [
            "Acme, inbox, workspaces",
            "# Design +",
            "Untitled",
            "# General +",
            "Handbook ▾",
            "  Holidays",
            "# Private +",
            "Untitled",
            "Diary",
            "# Shared with you",
            "Forecast",
            "Ideas",
          ],
          ["haptic selection", "openPage new page 2 isNew"],
        ],
        [does({ type: "newPage", section: "shared" })],
        [does({ type: "openInbox" }), undefined, ["openInbox"]],
        [does({ type: "openWorkspaces" }), undefined, ["openWorkspaces"]],
        [
          { do: "context", set: { unread: 120 } },
          [
            "Acme, inbox 99+, workspaces",
            "# Design +",
            "Untitled",
            "# General +",
            "Handbook ▾",
            "  Holidays",
            "# Private +",
            "Untitled",
            "Diary",
            "# Shared with you",
            "Forecast",
            "Ideas",
          ],
        ],
      ],
    },
  ),
  writtenScript("home", "one-teamspace", "a workspace with one teamspace calls it Workspace", {
    context: hosted,
    names,
    seed: [
      sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" }),
      teamspace(T.general, "General", true),
      member(T.general, "u1"),
      page(P.Handbook, "Handbook"),
      ...lives(P.Handbook, { teamspace: T.general }),
    ],
    start: [
      "Acme, inbox, workspaces",
      "# Workspace +",
      "Handbook",
      "# Private +",
      "(No pages yet)",
    ],
    steps: [
      [
        { do: "context", set: { unread: 3 } },
        ["Acme, inbox 3, workspaces", "# Workspace +", "Handbook", "# Private +", "(No pages yet)"],
      ],
    ],
  }),
  writtenScript("home", "kinds", "icons, and collections, whose pages are not in the tree", {
    context: local,
    names: { ...names },
    seed: [
      page(P.Trip, "Trip", null, { properties: { icon: "⛺" } }),
      run("database.create", { workspaceId: WORKSPACE, id: P.Ideas, title: "Tasks" }),
      run("database.createRow", { databaseId: P.Ideas, id: P.Tent, title: "Buy a tent" }),
      run("database.create", {
        workspaceId: WORKSPACE,
        id: P.Forecast,
        title: "Costs",
      }),
    ],
    start: ["Notes", "⛺ Trip", "Tasks []", "Costs []"],
    steps: [
      [does({ type: "togglePage", page: P.Ideas })],
      [
        change("doc.setProperties", { id: P.Trip, set: { icon: "doodle:star:blue" } }),
        ["Notes", "doodle:star:blue Trip", "Tasks []", "Costs []"],
      ],
    ],
  }),
  writtenScript("home", "long", "30 pages of a level, then a hundred more", {
    context: local,
    names,
    kept: { expanded: [P.Trip] },
    seed: [
      page(P.Trip, "Trip"),
      run(
        "doc.create",
        {
          workspaceId: WORKSPACE,
          id: "00000000-0000-7000-8001-00000000{nnnn}",
          title: "Day {n}",
          parentId: P.Trip,
        },
        32,
      ),
      page(P.Ideas, "Ideas"),
    ],
    start: ["Notes", "Trip ▾", ...days(30), "  (more)", "Ideas"],
    steps: [
      [
        does({ type: "showMore", entry: `more:${P.Trip}` }),
        ["Notes", "Trip ▾", ...days(32), "Ideas"],
      ],
    ],
  }),
  writtenScript(
    "home",
    "arrange",
    "a page put before, in and after others, and a step up or down",
    {
      context: local,
      names,
      seed: [...trip, page(P.Diary, "Diary")],
      start: ["Notes", "Trip ▸", "Ideas", "Diary"],
      steps: [
        [
          does({ type: "dropPage", page: P.Diary, section: "documents", before: P.Trip }),
          ["Notes", "Diary", "Trip ▸", "Ideas"],
        ],
        // It opens, to see the page where it went.
        [
          does({ type: "dropPage", page: P.Diary, section: "documents", parent: P.Trip }),
          ["Notes", "Trip ▾", "  Packing", "  Diary", "Ideas"],
          ["toast success Moved to Trip [Undo 1]"],
        ],
        [
          does({ type: "stepPage", page: P.Diary, by: "up" }),
          ["Notes", "Trip ▾", "  Diary", "  Packing", "Ideas"],
        ],
        // Past what is in the page beside it, not into that.
        [
          does({ type: "stepPage", page: P.Ideas, by: "up" }),
          ["Notes", "Ideas", "Trip ▾", "  Diary", "  Packing"],
        ],
        [does({ type: "stepPage", page: P.Ideas, by: "up" })],
        [
          does({
            type: "dropPage",
            page: P.Diary,
            section: "documents",
            after: P.Ideas,
          }),
          ["Notes", "Ideas", "Diary", "Trip ▾", "  Packing"],
          ["toast success Moved to the top level [Undo 2]"],
        ],
        [
          does({ type: "dropPage", page: P.Trip, section: "documents", parent: P.Packing }),
          undefined,
          ["toast error Could not move the page: A document cannot be moved into its own subtree"],
        ],
        [{ do: "fail", what: "writes", message: "The disk is full" }],
        [
          does({ type: "stepPage", page: P.Diary, by: "down" }),
          undefined,
          ["toast error Could not move the page: The disk is full"],
        ],
      ],
    },
  ),
  writtenScript("home", "undo", "a page dragged into another one and back, also a while later", {
    context: local,
    names,
    seed: [...trip, page(P.Diary, "Diary")],
    start: ["Notes", "Trip ▸", "Ideas", "Diary"],
    steps: [
      [
        does({ type: "dropPage", page: P.Ideas, section: "documents", parent: P.Trip }),
        ["Notes", "Trip ▾", "  Packing", "  Ideas", "Diary"],
        ["toast success Moved to Trip [Undo 1]"],
      ],
      // Put elsewhere among the same pages it is still in sight: nothing is said.
      [
        does({ type: "stepPage", page: P.Diary, by: "up" }),
        ["Notes", "Diary", "Trip ▾", "  Packing", "  Ideas"],
      ],
      // The toast goes and nothing happens. A screen reader's stays longer, so its button still does it.
      [{ do: "wait", ms: 6000 }],
      [does({ type: "undoStep", step: "1" }), ["Notes", "Diary", "Trip ▾", "  Packing", "Ideas"]],
    ],
  }),
  writtenScript("home", "undo-refused", "a page that was dragged and has gone since", {
    context: local,
    names,
    seed: [...trip, page(P.Diary, "Diary")],
    start: ["Notes", "Trip ▸", "Ideas", "Diary"],
    steps: [
      [
        does({ type: "dropPage", page: P.Ideas, section: "documents", parent: P.Trip }),
        ["Notes", "Trip ▾", "  Packing", "  Ideas", "Diary"],
        ["toast success Moved to Trip [Undo 1]"],
      ],
      [change("doc.delete", { id: P.Ideas }), ["Notes", "Trip ▾", "  Packing", "Diary"]],
      [change("doc.purge", { id: P.Ideas })],
      [
        does({ type: "undoStep", step: "1" }),
        undefined,
        ["toast error Could not undo: It is no longer here."],
      ],
    ],
  }),
  writtenScript("home", "other-people", "a move that changes who sees a page asks first", {
    context: hosted,
    names,
    seed: [...shared, page(P.Ideas, "Ideas"), ...lives(P.Ideas, { owner: "u1" }, "edit")],
    start: people(["(No pages yet)"], ["Handbook ▸"], ["Diary", "Ideas"]),
    steps: [
      [
        does({ type: "dropPage", page: P.Diary, section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      [does({ type: "answer", ask: "1", yes: false })],
      [
        does({ type: "dropPage", page: P.Diary, section: T.design }),
        undefined,
        ["confirm Everyone in Design will see this page Move: The pages inside it move with it."],
      ],
      // There at once; sync says so later.
      [
        does({ type: "answer", ask: "2", yes: true }),
        people(["Diary"], ["Handbook ▸"], ["Ideas"]),
        ["toast success Moved to Design [Undo 1]"],
      ],
      [asChange(lives(P.Diary, { teamspace: T.design })[0]!)],
      [
        does({ type: "dropPage", page: P.Diary, section: "private", before: P.Ideas }),
        undefined,
        ["confirm Only you will see this page Move: The pages inside it move with it."],
      ],
      [{ do: "fail", what: "server", message: "Offline" }],
      [
        does({ type: "answer", ask: "3", yes: true }),
        undefined,
        ["toast error Could not move the page: Offline"],
      ],
      [{ do: "release" }],
      // Into a page that other people see, which takes full access: nobody is asked first.
      [
        does({ type: "dropPage", page: P.Ideas, section: T.general, parent: P.Handbook }),
        undefined,
        [
          "toast error Could not move the page: Moving it there changes who can see it, which takes full access to the page.",
        ],
      ],
      [
        does({ type: "dropPage", page: P.Ideas, section: T.design }),
        undefined,
        [
          "toast error Could not move the page: Moving it there changes who can see it, which takes full access to the page.",
        ],
      ],
      [
        does({ type: "togglePage", page: P.Handbook }),
        people(["Diary"], ["Handbook ▾", "  Holidays"], ["Ideas"]),
      ],
      // Among the same people there is nothing to ask.
      [
        does({ type: "dropPage", page: P.Holidays, section: T.general, before: P.Handbook }),
        people(["Diary"], ["Holidays", "Handbook"], ["Ideas"]),
        ["toast success Moved to the top level [Undo 2]"],
      ],
    ],
  }),
  writtenScript("home", "read-only", "a page someone may only read stays where it is", {
    context: hosted,
    names,
    kept: { collapsed: [T.design] },
    seed: [
      ...workspace,
      page(P.Handbook, "Handbook"),
      ...lives(P.Handbook, { teamspace: T.general }, "view"),
      page(P.Holidays, "Holidays"),
      ...lives(P.Holidays, { teamspace: T.general }, "comment"),
    ],
    start: [
      "Acme, inbox, workspaces",
      "# Design + ▸",
      "# General +",
      "Handbook",
      "Holidays",
      "# Private +",
      "(No pages yet)",
    ],
    steps: [
      [does({ type: "dropPage", page: P.Holidays, section: T.general, before: P.Handbook })],
      [does({ type: "stepPage", page: P.Handbook, by: "down" })],
      [does({ type: "openPage", page: P.Handbook }), undefined, ["openPage Handbook"]],
    ],
  }),
  writtenScript("home", "status", "sync is spoken of only when something is wrong, and stays so", {
    context: hosted,
    names,
    kept: { collapsed: [T.design, T.general] },
    seed: workspace,
    start: quiet(),
    steps: [
      [{ do: "context", set: { sync: { ...synced, state: "offline", pendingOperations: 2 } } }],
      // Back before anyone needed to know.
      [wait(1000)],
      [{ do: "context", set: { sync: { ...synced, state: "syncing" } } }],
      [wait(1500)],
      [{ do: "context", set: { sync: { ...synced, state: "offline", pendingOperations: 2 } } }],
      [wait(1500), quiet("! Offline, 2 changes waiting")],
      [does({ type: "openNotice" }), undefined, ["openWorkspaces"]],
      [{ do: "context", set: { sync: { ...synced, rejected: 1 } } }],
      [wait(1500), quiet("! 1 change could not be saved")],
      [{ do: "context", set: { sync: { ...synced, state: "auth-expired" } } }],
      [wait(1500), quiet("! Sign in again to sync")],
      [{ do: "context", set: { sync: synced } }],
      [wait(1500), quiet()],
    ],
  }),
  writtenScript(
    "home",
    "first-sync",
    "a workspace on its way for the first time, and an empty one",
    {
      context: { ...hosted, sync: { ...synced, state: "syncing", awaitingFirstSync: true } },
      names,
      seed: [],
      start: ["Lydie Cloud, inbox, workspaces", "(syncing: Getting your pages)"],
      steps: [
        [
          asChange(sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" })),
          ["Acme, inbox, workspaces", "(syncing: Getting your pages)"],
        ],
        [
          { do: "context", set: { sync: synced } },
          ["Acme, inbox, workspaces", "# Private +", "(No pages yet)"],
        ],
      ],
    },
  ),
  writtenScript("home", "empty", "no notes yet, and the first one", {
    context: local,
    names,
    seed: [],
    start: ["Notes", "(empty: No pages yet. Make the first one with the button below.)"],
    steps: [
      [
        does({ type: "newPage" }),
        ["Notes", "Untitled"],
        ["haptic selection", "openPage new page 1 isNew"],
      ],
      [{ do: "fail", what: "writes", message: "The disk is full" }],
      [
        does({ type: "newPage" }),
        undefined,
        ["haptic selection", "toast error Could not make a page: The disk is full"],
      ],
    ],
  }),
  writtenScript(
    "home",
    "loading",
    "nothing until every open level is read, then a level at a time",
    {
      context: local,
      names,
      kept: { expanded: [P.Trip] },
      seed: [...trip, page(P.Tent, "Tent", P.Ideas)],
      before: [{ do: "hold", what: "pages" }],
      start: ["Notes", "(loading)"],
      steps: [
        [{ do: "release" }, ["Notes", "Trip ▾", "  Packing", "Ideas ▸"]],
        [{ do: "hold", what: "pages" }],
        [does({ type: "togglePage", page: P.Ideas }), ["Notes", "Trip ▾", "  Packing", "Ideas ▾"]],
        [{ do: "release" }, ["Notes", "Trip ▾", "  Packing", "Ideas ▾", "  Tent"]],
      ],
    },
  ),
  writtenScript("home", "error", "pages that cannot be read, and can again", {
    context: local,
    names,
    seed: trip,
    before: [{ do: "fail", what: "pages", message: "The file is damaged" }],
    start: ["Notes", "(failed: Your pages could not be read. The file is damaged)"],
    steps: [
      [{ do: "release" }, ["Notes", "Trip ▸", "Ideas"]],
      [does({ type: "togglePage", page: P.Trip }), ["Notes", "Trip ▾", "  Packing", "Ideas"]],
    ],
  }),
  writtenScript("home", "hosted-error", "a hosted workspace that cannot be read, and can again", {
    context: hosted,
    names,
    seed: shared,
    before: [{ do: "fail", what: "pages", message: "The file is damaged" }],
    start: [
      "Lydie Cloud, inbox, workspaces",
      "(failed: Your pages could not be read. The file is damaged)",
    ],
    steps: [
      [does({ type: "openNotice" })],
      [{ do: "release" }, people(["(No pages yet)"], ["Handbook ▸"], ["Diary"])],
    ],
  }),
];

function days(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `  Day ${i + 1}`);
}
function people(design: string[], general: string[], own: string[]): string[] {
  return [
    "Acme, inbox, workspaces",
    "# Design +",
    ...design,
    "# General +",
    ...general,
    "# Private +",
    ...own,
  ];
}
function quiet(...notice: string[]): string[] {
  return [
    "Acme, inbox, workspaces",
    ...notice,
    "# Design + ▸",
    "# General + ▸",
    "# Private +",
    "(No pages yet)",
  ];
}
