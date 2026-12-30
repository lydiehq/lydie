// What each row of a list offers. Nearly all rows offer one of two or three menus, so a row says a short key
// and State says once what that key offers. What is chosen goes to the screen `rowActions`.
import type { DocumentAccess } from "../../access.ts";
import type { Favorite } from "../../favorite.ts";
import type { RowMenu } from "../page-menu/contract.ts";
import type { PageKind } from "../schema.ts";
import { pageActions, pageLink } from "./actions.ts";
import { onlyReads } from "./move-rule.ts";
import { createAsker, createIdsAsker } from "./reads.ts";
import type { PageReads } from "./reads.ts";

export type MenuPorts = {
  hosted: boolean;
  reads: Pick<PageReads, "live">;
  // The web app, where a page has an address; null for a build that names none.
  webUrl: string | null;
};
export type MenuRow = { id: string; kind: PageKind };

export type RowMenus = {
  // Of the rows that State has now, all at once: one question to the store for all of them.
  read(rows: readonly MenuRow[]): {
    // Null until it is known what this person may do.
    of(row: MenuRow): string | null;
    // Of the keys that were given out.
    menus(): RowMenu[];
  };
  follow(): void;
  leave(): void;
};

const NONE = { of: () => null, menus: () => [] };

// Without ports the app draws no menus, and nothing is asked.
export function createRowMenus(ports: MenuPorts | undefined, changed: () => void): RowMenus {
  if (!ports) return { read: () => NONE, follow() {}, leave() {} };
  const { hosted, reads, webUrl } = ports;
  const asker = createAsker(reads, changed);
  const levels = createIdsAsker(reads, "levels", (row: DocumentAccess) => row.documentId, changed);
  const known = new Map<string, RowMenu>();
  let starred: { of: readonly Favorite[]; ids: ReadonlySet<string> } = { of: [], ids: new Set() };

  const menuFor = (
    { kind }: MenuRow,
    level: DocumentAccess["level"],
    favorite: boolean,
    link: boolean,
  ) => {
    // The same key for the same menu, whichever row came first.
    const id = [kind === "row", onlyReads(level), favorite, link]
      .reduce((sum, is, bit) => sum + (is ? 1 << bit : 0), 10)
      .toString(36);
    let menu = known.get(id);
    if (!menu) {
      menu = { id, actions: pageActions({ kind, hosted, level, favorite, link }) };
      known.set(id, menu);
    }
    return menu;
  };

  return {
    read(rows) {
      if (rows.length === 0) return NONE;
      const favorites = asker.ask("favorites", {});
      const workspace = hosted ? asker.ask("workspace", {}) : null;
      const levelOf = hosted ? levels.ask(rows.map((row) => row.id)) : null;
      if (favorites.isLoading || workspace?.isLoading) return NONE;
      if (starred.of !== favorites.data)
        starred = {
          of: favorites.data,
          ids: new Set(favorites.data.map((favorite) => favorite.documentId)),
        };
      const [here] = workspace?.data ?? [];
      const link = here !== undefined && pageLink(webUrl, here, { id: "", title: "" }) !== null;
      const given = new Map<string, RowMenu>();
      return {
        of(row) {
          const access = levelOf ? levelOf(row.id) : null;
          if (access === undefined) return null;
          const menu = menuFor(row, access?.level ?? null, starred.ids.has(row.id), link);
          given.set(menu.id, menu);
          return menu.id;
        },
        menus: () => [...given.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      };
    },
    follow() {
      asker.follow();
      levels.follow();
    },
    leave() {
      asker.leave();
      levels.leave();
    },
  };
}

// A row with its menu, the same object for as long as neither is another.
export function withMenu<Row extends { menu: string | null }>(): (
  row: Row,
  menu: string | null,
) => Row {
  const known = new WeakMap<Row, Row>();
  return (row, menu) => {
    if (row.menu === menu) return row;
    let made = known.get(row);
    if (made?.menu !== menu) known.set(row, (made = { ...row, menu }));
    return made!;
  };
}
