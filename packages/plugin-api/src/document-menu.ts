// The context menu on a document in a list (the sidebar's tree, Home's "Jump back in"): the same
// items wherever it opens. The list carries out the built-in actions itself (rename is inline
// there); what plugins add (`documentMenu`) runs through `runDocumentMenuAction`.
import {
  Delete2Regular,
  ExternalLinkRegular,
  FileNewRegular,
  LayoutRightRegular,
  Pencil2Regular,
} from "@lydie/ui";
import type { ContextMenuItem } from "@lydie/ui";
import { createElement } from "react";
import type { ReactNode } from "react";

import { documentMenuLabel } from "./plugin.ts";
import type { AppApi, Contributed, DocumentRef, DocumentSelection } from "./plugin.ts";
import { moveToTrash } from "./trash.ts";

export type DocumentMenuAction = "open-tab" | "open-split" | "new-child" | "rename" | "delete";

type Contribution = Contributed<"documentMenu">;

const PLUGIN_PREFIX = "plugin:";
// Items that make something inside the document follow "New document inside".
const NEW_GROUP = "new";
const actionId = (m: Contribution) => `${PLUGIN_PREFIX}${m.pluginId}:${m.id}`;

export function documentMenuItems(
  doc: DocumentRef,
  contributions: readonly Contribution[],
): ContextMenuItem[] {
  const items = (list: readonly Contribution[]): ContextMenuItem[] =>
    list.map(({ submenu, ...m }) => ({
      id: actionId(m),
      label: documentMenuLabel(m, doc),
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.danger ? { danger: true } : {}),
      ...(submenu
        ? { submenu: (close: () => void) => createElement(submenu, { doc, close }) }
        : {}),
    }));
  const shown = contributions
    .filter((m) => !m.when || m.when(doc))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return [
    { id: "open-tab", label: "Open in new tab", icon: createElement(ExternalLinkRegular) },
    { id: "open-split", label: "Open to the right", icon: createElement(LayoutRightRegular) },
    { type: "separator", id: "s1" },
    { id: "new-child", label: "New document inside", icon: createElement(FileNewRegular) },
    ...items(shown.filter((m) => m.group === NEW_GROUP)),
    { id: "rename", label: "Rename", icon: createElement(Pencil2Regular) },
    ...items(shown.filter((m) => m.group !== NEW_GROUP)),
    { type: "separator", id: "s2" },
    { id: "delete", label: "Move to trash", icon: createElement(Delete2Regular), danger: true },
  ];
}

// Runs a plugin's item and returns null, or returns the built-in action for the list to carry out.
export function runDocumentMenuAction(
  action: string,
  doc: DocumentRef,
  contributions: readonly Contribution[],
  app: AppApi,
): DocumentMenuAction | null {
  if (action.startsWith(PLUGIN_PREFIX)) {
    void contributions.find((m) => actionId(m) === action)?.run(doc, app);
    return null;
  }
  return action as DocumentMenuAction;
}

export type DocumentSelectionAction = {
  id: string;
  label: string;
  // In the command palette, where the single document's action is named differently ("Delete
  // document", not "Move to trash").
  paletteTitle?: string;
  icon?: ReactNode;
  danger?: boolean;
  run(): void | Promise<void>;
};

// What can be done to a selection of several documents, the same in the list's context menu and
// the command palette: open them, what plugins offer for several (`documentMenu` items with
// `many` that apply to each of them), move them to the trash.
export function selectionActions(
  selection: DocumentSelection,
  contributions: readonly Contribution[],
  app: AppApi,
): DocumentSelectionAction[] {
  const { docs, top } = selection;
  const count = docs.length;
  return [
    {
      id: "open-tab",
      label: `Open ${count} in new tabs`,
      paletteTitle: `Open ${count} documents in new tabs`,
      icon: createElement(ExternalLinkRegular),
      // The first comes to the front, the rest open behind it.
      run: () =>
        docs.forEach((d, i) => app.openDoc(d.id, { mode: i === 0 ? "tab" : "background" })),
    },
    ...contributions
      .flatMap((m) =>
        m.many && docs.every((d) => !m.when || m.when(d)) ? [{ m, many: m.many }] : [],
      )
      .sort((a, b) => (a.m.order ?? 0) - (b.m.order ?? 0))
      .map(({ m, many }) => ({
        id: actionId(m),
        label: many.label(docs),
        ...(m.icon ? { icon: m.icon } : {}),
        ...(m.danger ? { danger: true } : {}),
        run: () => many.run(docs, app),
      })),
    {
      id: "delete",
      label: `Move ${count} documents to trash`,
      paletteTitle: `Delete ${count} documents`,
      icon: createElement(Delete2Regular),
      danger: true,
      async run() {
        const scope = selection.scope ?? app.historyScope();
        if (await moveToTrash(app, top, { total: count, scope })) selection.clear();
      },
    },
  ];
}

// The actions as a context menu, the destructive ones last under a separator.
export function selectionMenuItems(actions: readonly DocumentSelectionAction[]): ContextMenuItem[] {
  const item = (a: DocumentSelectionAction) => ({
    id: a.id,
    label: a.label,
    ...(a.icon ? { icon: a.icon } : {}),
    ...(a.danger ? { danger: true } : {}),
  });
  const safe = actions.filter((a) => !a.danger);
  const danger = actions.filter((a) => a.danger);
  return [
    ...safe.map(item),
    ...(safe.length > 0 && danger.length > 0 ? [{ type: "separator" as const, id: "s2" }] : []),
    ...danger.map(item),
  ];
}
