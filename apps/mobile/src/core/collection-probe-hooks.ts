// What the collection screens tell the dev-only probe (collection-probe.ts), which is the only
// thing that sets `globalThis.__collectionProbe`. Without it these hooks do nothing.
import type { GroupKey, PropertyValue } from "@lydie/contract";
import { itemsOf } from "@lydie/contract/screens";
import type { CollectionChart } from "@lydie/contract/screens";

import type { Personal } from "./collection-view";

export type ProbeCard = { id: string; title: string };

export type CollectionProbeHooks = {
  screen(screen: {
    view: { id: string; name: string };
    choose: (viewId: string) => void;
    newRow: (group?: GroupKey) => void;
    search: (text: string) => void;
  }): void;
  // The list as it is drawn: a group as "# key", a row by its title, null for one not read yet.
  list(list: {
    viewId: string;
    isLoading: boolean;
    lines: (string | null)[];
    // Of a table, beside the title.
    columns?: string[];
  }): void;
  // A table's cell that is drawn; `press` taps it.
  cell(cell: { pageId: string; name: string; press: () => void }): void;
  // The sheet that filters and sorts, as it is opened.
  filter(sheet: {
    lines: string[];
    change: (patch: Personal | null) => void;
    save: () => Promise<void>;
  }): void;
  views(sheet: { names: string[]; pick: (name: string) => void }): void;
  board(board: {
    viewId: string;
    move: (card: ProbeCard, from: GroupKey) => void;
    // Lets a card go over the column at `index`, as its card number `at`.
    drop: (card: ProbeCard, from: GroupKey, index: number, at: number) => void;
  }): void;
  // A column that is read: the one on screen and those beside it.
  column(column: { key: GroupKey; rows: readonly ProbeCard[] }): void;
  // How many pages each day on screen has, and the day listed under them with its own.
  calendar(calendar: {
    viewId: string;
    isLoading: boolean;
    days: Record<string, number>;
    selected: string;
    listed: string[];
    pick: (day: string) => void;
    step: (by: number) => void;
    add: () => void;
  }): void;
  chart(chart: { viewId: string; chart: CollectionChart | null }): void;
  // The sheet a card is moved with.
  moving(sheet: { groups: GroupKey[]; pick: (group: GroupKey) => void }): void;
  // A row's menu. `hold` is the press that fills it; `run` chooses an action by its id.
  menu(menu: {
    pageId: string;
    actions: string[];
    hold: () => void;
    run: (action: string) => void;
  }): void;
  // The sheet a page is moved with.
  movingPage(sheet: { pageId: string; pick: (parentId: string | null) => void }): void;
  trash(trash: { ids: string[]; restore: (id: string) => void }): void;
  // "Moved to trash", while it shows.
  undo(undo: () => void): void;
  // The properties above a page's text, each as "Name: value".
  head(head: {
    pageId: string;
    height: number;
    lines: string[];
    more: number;
    open: (name: string) => void;
  }): void;
  // A property edited in place; `type` types and leaves the field, `toggle` presses the switch.
  field(field: {
    pageId: string;
    name: string;
    type?: (text: string) => void;
    toggle?: (on: boolean) => void;
  }): void;
  // The sheet that edits one property.
  sheet(sheet: { name: string; write: (value: PropertyValue) => void; choices: string[] }): void;
};

export function collectionProbeHooks(): CollectionProbeHooks | undefined {
  return (globalThis as { __collectionProbe?: CollectionProbeHooks }).__collectionProbe;
}

// A list as the probe reads it: a section as "# key", a row by its title, null for one not here.
export function probeLines(
  body: Parameters<typeof itemsOf>[0] & { rows: readonly { position: number; title: string }[] },
): (string | null)[] {
  const titles = new Map(body.rows.map((row) => [row.position, row.title]));
  return itemsOf(body).map((item) =>
    item.kind === "group"
      ? `# ${JSON.parse(item.section.id) as string | null}`
      : (titles.get(item.position) ?? null),
  );
}
