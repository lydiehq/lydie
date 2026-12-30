// What the rows of lists offer, and what comes of what is chosen there.
import type {
  CollectionState,
  HomeState,
  RowActionsAction,
  RowMenu,
  SearchState,
  Step,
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

const P = pageIds("Trip", "Packing", "Tent", "Tasks", "Paint", "Plan");
const names = namesOf(P);
const G = "t-general";
const local = { me: null, hosted: false, webUrl: null };
const hosted = { me: "u1", hosted: true, webUrl: "https://notes.example" };
const workspace = [
  sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" }),
  teamspace(G, "General", true),
  member(G, "u1"),
];
const here = { teamspace: G };
const full: Step = { do: "fail", what: "writes", message: "The disk is full" };

const choose = (id: string, action: Extract<RowActionsAction, { type: "choose" }>["action"]) =>
  does({ type: "choose", page: id, action });
const does = (action: RowActionsAction): Step => ({ do: "dispatch", action });

export const readRowActions = (): string[] => [];

const TRASHED = (title: string, step: number) => [
  `toast success Moved “${title}” to trash [Undo ${step}]`,
];
const ASKS =
  "confirm Move “Trip” to the trash? Move to trash destructive: You can restore it from the trash.";

export const rowActionsScripts: WrittenScript[] = [
  writtenScript("rowActions", "local", "what each choice from a row's menu asks for", {
    context: local,
    names,
    seed: [page(P.Trip, "Trip"), page(P.Packing, "Packing", P.Trip)],
    start: [],
    steps: [
      [choose(P.Packing, "open"), undefined, ["openPage Packing"]],
      [choose(P.Trip, "move"), undefined, ["movePage Trip"]],
      [choose(P.Trip, "rename"), undefined, ["askName Trip Trip"]],
      [does({ type: "rename", page: P.Trip, title: "  " })],
      [choose(P.Trip, "rename"), undefined, ["askName Trip "]],
      [choose(P.Trip, "new-inside"), undefined, ["openPage new page 1 isNew"]],
      [choose(P.Trip, "favorite")],
      // Neither is a menu's of this page.
      [choose(P.Trip, "duplicate")],
      [choose(P.Trip, "copy-link")],
    ],
  }),
  writtenScript(
    "rowActions",
    "trash",
    "one page after the other, and the first of them brought back",
    {
      context: local,
      names,
      seed: [page(P.Trip, "Trip"), page(P.Packing, "Packing", P.Trip), page(P.Tent, "Tent")],
      start: [],
      steps: [
        [choose(P.Tent, "trash"), undefined, TRASHED("Tent", 1)],
        [choose(P.Trip, "trash"), undefined, [ASKS]],
        [does({ type: "answer", ask: "1", yes: true }), undefined, TRASHED("Trip", 2)],
        [choose(P.Tent, "open")],
        [does({ type: "undoStep", step: "1" })],
        [choose(P.Tent, "open"), undefined, ["openPage Tent"]],
        [does({ type: "undoStep", step: "1" })],
        [choose(P.Trip, "open")],
      ],
    },
  ),
  writtenScript("rowActions", "trash-undo-refused", "a page that has gone for good since", {
    context: local,
    names,
    seed: [page(P.Tent, "Tent")],
    start: [],
    steps: [
      [choose(P.Tent, "trash"), undefined, TRASHED("Tent", 1)],
      [change("doc.purge", { id: P.Tent })],
      [
        does({ type: "undoStep", step: "1" }),
        undefined,
        ["toast error Could not undo: It is no longer here."],
      ],
    ],
  }),
  writtenScript("rowActions", "row", "a row of a collection is duplicated, without a way back", {
    context: local,
    names,
    seed: [
      run("database.create", { workspaceId: WORKSPACE, id: P.Tasks, title: "Tasks" }),
      run("database.createRow", { databaseId: P.Tasks, id: P.Paint, title: "Paint" }),
    ],
    start: [],
    steps: [[choose(P.Paint, "duplicate"), undefined, ["toast success Duplicated"]]],
  }),
  writtenScript("rowActions", "hosted", "access is looked at again when something is chosen", {
    context: hosted,
    names,
    seed: [...workspace, page(P.Trip, "Trip"), ...lives(P.Trip, here)],
    start: [],
    steps: [
      [
        choose(P.Trip, "copy-link"),
        undefined,
        [
          `copy https://notes.example/w/acme/d/trip-${P.Trip.replaceAll("-", "")} Link copied Could not copy the link`,
          "haptic success",
        ],
      ],
      [choose(P.Trip, "rename"), undefined, ["askName Trip Trip"]],
      [asChange(lives(P.Trip, here, "view")[1]!)],
      [does({ type: "rename", page: P.Trip, title: "Tour" })],
      [choose(P.Trip, "trash")],
      [choose(P.Trip, "favorite")],
    ],
  }),
  writtenScript("rowActions", "failures", "what cannot be done is said", {
    context: local,
    names,
    seed: [page(P.Tent, "Tent")],
    before: [full],
    start: [],
    steps: [
      [
        choose(P.Tent, "favorite"),
        undefined,
        ["toast error Could not change your favorites: The disk is full"],
      ],
      [
        does({ type: "rename", page: P.Tent, title: "Tour" }),
        undefined,
        ["toast error Could not rename the page: The disk is full"],
      ],
      [
        choose(P.Tent, "trash"),
        undefined,
        ["toast error Could not move the page to the trash: The disk is full"],
      ],
      [{ do: "release" }],
      [{ do: "fail", what: "pages", message: "The disk is gone" }],
      [
        choose(P.Tent, "open"),
        undefined,
        ["toast error Could not open the page: The disk is gone"],
      ],
    ],
  }),
];

// "Trip: i", then what each menu offers.
const withMenus = (
  rows: readonly { title: string; menu: string | null }[],
  menus: readonly RowMenu[],
) => [
  ...rows.map(({ title, menu }) => `${title}: ${menu ?? "none"}`),
  ...menus.map(({ id, actions }) => `${id} = ${actions.map((action) => action.title).join(", ")}`),
];
const inHome = ({ sections, menus }: HomeState) =>
  withMenus(
    sections.flatMap(({ entries }) => entries.flatMap((e) => (e.kind === "page" ? [e] : []))),
    menus,
  );
const inSearch = ({ hits, menus }: SearchState) => withMenus(hits, menus);
const inCollection = ({ body, menus }: CollectionState) =>
  withMenus(
    body.kind === "board"
      ? body.columns.flatMap(({ cards }) => cards)
      : "rows" in body
        ? body.rows
        : [],
    menus,
  );

const menu = (key: string, { star = "Add to", reads = false, copies = false } = {}) =>
  `${key} = ${[
    "Open",
    ...(reads ? [] : ["New page inside", "Rename"]),
    ...(copies ? ["Duplicate"] : []),
    `${star} favorites`,
    ...(reads ? [] : ["Move to…"]),
    ...(copies ? [] : ["Copy link"]),
    ...(reads ? [] : ["Move to trash"]),
  ].join(", ")}`;

const typed = (text: string): Step => ({ do: "dispatch", action: { type: "search", text } });

export const listMenuScripts: WrittenScript[] = [
  writtenScript("home", "menus", "what each row offers, said once for all that offer the same", {
    context: { ...hosted, canSwitch: true, unread: 0, sync: null },
    names,
    read: inHome,
    seed: [
      ...workspace,
      page(P.Trip, "Trip"),
      ...lives(P.Trip, here),
      page(P.Packing, "Packing"),
      ...lives(P.Packing, here, "view"),
      page(P.Tent, "Tent"),
      ...lives(P.Tent, here),
    ],
    start: ["Trip: i", "Packing: k", "Tent: i", menu("i"), menu("k", { reads: true })],
    steps: [
      // The favorite is there twice.
      [
        change("favorite.add", { documentId: P.Tent }),
        [
          "Tent: m",
          "Trip: i",
          "Packing: k",
          "Tent: m",
          menu("i"),
          menu("k", { reads: true }),
          menu("m", { star: "Remove from" }),
        ],
      ],
      [
        change("favorite.remove", { documentId: P.Tent }),
        ["Trip: i", "Packing: k", "Tent: i", menu("i"), menu("k", { reads: true })],
      ],
      [
        asChange(lives(P.Packing, here, "edit")[1]!),
        ["Trip: i", "Packing: i", "Tent: i", menu("i")],
      ],
      [change("doc.delete", { id: P.Trip }), ["Packing: i", "Tent: i", menu("i")]],
    ],
  }),
  writtenScript("search", "menus", "what is found offers what it is, and nothing once it is gone", {
    context: hosted,
    names,
    read: inSearch,
    server: {
      search: { tent: [{ id: P.Plan, title: "Plan", snippet: "A <mark>tent</mark>", score: 1 }] },
    },
    seed: [...workspace, page(P.Tent, "Tent"), ...lives(P.Tent, here, "view")],
    start: ["Tent: k", menu("k", { reads: true })],
    steps: [
      [typed("tent")],
      // Not on this device.
      [{ do: "wait", ms: 200 }, ["Tent: k", "Plan: none", menu("k", { reads: true })]],
      [change("doc.delete", { id: P.Tent }), ["Tent: none", "Plan: none"]],
      [
        change("doc.restore", { id: P.Tent }),
        ["Tent: k", "Plan: none", menu("k", { reads: true })],
      ],
    ],
  }),
  writtenScript("collection", "menus", "a row of a collection offers what its own access allows", {
    context: {
      me: "u1",
      today: "2027-01-05",
      names: {},
      canEdit: true,
      hosted: true,
      webUrl: hosted.webUrl,
    },
    names,
    open: P.Tasks,
    read: inCollection,
    seed: [
      ...workspace,
      run("database.create", { workspaceId: WORKSPACE, id: P.Tasks, title: "Tasks" }),
      run("database.createRow", { databaseId: P.Tasks, id: P.Paint, title: "Paint" }),
      run("database.createRow", { databaseId: P.Tasks, id: P.Plan, title: "Plan" }),
      ...lives(P.Tasks, here),
      ...lives(P.Paint, here),
      ...lives(P.Plan, here, "view"),
    ],
    start: ["Paint: j", "Plan: l", menu("j"), menu("l", { reads: true })],
    steps: [
      [
        change("doc.rename", { id: P.Paint, title: "Paint it" }),
        ["Paint it: j", "Plan: l", menu("j"), menu("l", { reads: true })],
      ],
      [asChange(lives(P.Plan, here, "full")[1]!), ["Paint it: j", "Plan: j", menu("j")]],
    ],
  }),
  writtenScript("collection", "menus-local", "on this device a row can be duplicated", {
    context: { me: "local", today: "2027-01-05", names: {}, canEdit: true, hosted: false },
    names,
    open: P.Tasks,
    read: inCollection,
    seed: [
      run("database.create", { workspaceId: WORKSPACE, id: P.Tasks, title: "Tasks" }),
      run("database.createRow", { databaseId: P.Tasks, id: P.Paint, title: "Paint" }),
    ],
    start: ["Paint: b", menu("b", { copies: true })],
    steps: [],
  }),
];
