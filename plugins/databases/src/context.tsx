// What every part of a collection's screen needs: the definition, the effective view (the saved
// view with this device's personal overlay on top), the query params (with the search applied)
// and the actions that go through operations.
import { useApp, useBackend, useDeviceSetting, useOps, useQuery, useTab } from "@lydie/plugin-api";
import type { OpenGesture, TransactionOps } from "@lydie/plugin-api";
import {
  effectiveDefault,
  groupedValues,
  groupMoveValues,
  impliedValues,
  renameOptionInView,
} from "@lydie/plugin-api/databases";
import type {
  DatabaseDefinition,
  DatabaseView,
  DatabaseViewParams,
  GroupKey,
  PropertyValue,
  TemplateRef,
  ViewConfig,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { notifyError } from "./notify.ts";
import {
  changesRows,
  isEmptyOverlay,
  mergeOverlay,
  overlayAfterSave,
  overlayStorageKey,
  patchOverlay,
  pruneOverlay,
  renamedOptions,
} from "./overlay.ts";
import type { ViewOverlay } from "./overlay.ts";
import { usePeekActions } from "./peek.ts";

export type CreateRowInput = {
  group?: GroupKey;
  subGroup?: GroupKey;
  values?: Record<string, PropertyValue>;
  afterId?: string;
  title?: string;
  // The template to start from; null for an empty page. Absent: the collection's default one.
  templateId?: string | null;
};

// What `database.createRow` takes.
export type CreateRowOp = Parameters<TransactionOps["database"]["createRow"]>[0];

export type MoveRowInput = {
  row: ViewRow;
  beforeId?: string;
  afterId?: string;
  group?: GroupKey;
  fromGroup?: GroupKey;
  subGroup?: GroupKey;
  fromSubGroup?: GroupKey;
};

export type ViewContextValue = {
  definition: DatabaseDefinition;
  // The effective view: the saved one with this device's overlay on top.
  view: DatabaseView;
  databaseId: string;
  // The view's query without a window (overlay and search applied).
  params: DatabaseViewParams;
  // Inline in a document: shorter, fewer controls.
  compact: boolean;
  // The page it is on is full width (`full-width: true`): its text column has no cap.
  fullWidth: boolean;
  // A patch of the view's settings. Filter, sorts, grouping, columns, summaries, limit and layout
  // change this device's overlay (personal until saved); other keys are saved.
  updateView: (
    config: Partial<ViewConfig>,
    options?: { coalesce?: string; label?: string },
  ) => void;
  openRow: (id: string, gesture?: OpenGesture) => void;
  peekRow: (id: string) => void;
  // Closes this collection's panel (`usePeek` says which page is open in it).
  closePeek: () => void;
  // From the default template, unless `templateId` says otherwise.
  createRow: (input?: CreateRowInput) => Promise<string>;
  // The collection's page templates and the default one, if any.
  templates: readonly TemplateRef[];
  defaultTemplateId: string | null;
  // The `database.createRow` input `createRow` runs, for a transaction of several steps. Without a
  // template: pasted lines bring their own values.
  rowInput: (input?: CreateRowInput) => CreateRowOp;
  // A manual-order and/or group move that follows the effective grouping (one undo step).
  moveRow: (input: MoveRowInput, options?: { label?: string }) => Promise<void>;
  // The view as everyone sees it, and this device's changes over it.
  savedView: DatabaseView;
  overlay: ViewOverlay;
  edited: boolean;
  // One `database.updateView` (one undo step), then the overlay is cleared.
  saveView: () => Promise<void>;
  resetView: () => void;
  // Why the overlay cannot be saved for everyone (no edit access), or null.
  saveBlockedReason: string | null;
};

const Context = createContext<ViewContextValue | null>(null);

// A view setting edited faster than the view re-renders: the latest edit wins until the value
// shown changes.
export function useDraft<T>(saved: T): [T, (next: T) => void] {
  const [draft, setDraft] = useState<{ base: T; value: T } | null>(null);
  const value = draft && draft.base === saved ? draft.value : saved;
  return [value, (next: T) => setDraft({ base: saved, value: next })];
}

export function useViewContext(): ViewContextValue {
  const value = use(Context);
  if (!value) throw new Error("useViewContext needs a collection view above it");
  return value;
}

// This device's overlay on a saved view (per embed when `embed` is given) and the effective view.
export function useViewOverlay(saved: DatabaseView | undefined, embed: string | null) {
  const key = overlayStorageKey(saved?.id ?? "none", embed);
  const [stored] = useDeviceSetting<unknown>(key, null);
  const config = saved?.config;
  const overlay = config ? pruneOverlay(config, stored) : {};
  const view =
    saved && !isEmptyOverlay(overlay)
      ? { ...saved, config: mergeOverlay(saved.config, overlay) }
      : saved;
  return { key, overlay, view };
}

export function ViewProvider({
  definition,
  savedView,
  view,
  overlay,
  overlayKey,
  params,
  compact,
  fullWidth,
  children,
}: {
  definition: DatabaseDefinition;
  savedView: DatabaseView;
  view: DatabaseView;
  overlay: ViewOverlay;
  overlayKey: string;
  params: DatabaseViewParams;
  compact: boolean;
  fullWidth: boolean;
  children: ReactNode;
}) {
  const app = useApp();
  const ops = useOps();
  const backend = useBackend();
  const tabId = useTab()?.id ?? null;
  const peek = usePeekActions();
  const databaseId = definition.database.id;
  // Hosted: view or comment access cannot save a view (local workspaces have no access rows).
  const level = useQuery("doc.access", { id: databaseId }).data[0]?.level ?? null;
  const saveBlockedReason =
    level === "view" || level === "comment"
      ? "You can view this collection but not change it for everyone"
      : null;
  // The saved config a "Save for everyone" was made on top of, until the new one arrives.
  const savingFrom = useRef<ViewConfig | null>(null);
  useEffect(() => {
    const from = savingFrom.current;
    if (!from) return;
    const next = overlayAfterSave(from, savedView.config, app.storage.get(overlayKey));
    if (!next) return;
    savingFrom.current = null;
    app.storage.set(overlayKey, isEmptyOverlay(next) ? null : next);
  }, [app, overlayKey, savedView.config]);
  const templates = useQuery("database.templates", { databaseId }).data;
  const defaultTemplateId = effectiveDefault(
    templates,
    definition.database.config.defaultTemplateId,
  );
  // An option renamed while the view is open is renamed in this device's changes too, as the
  // operation does in the saved view: a personal "Status is Done" keeps its pages.
  const known = useRef(definition.properties);
  useEffect(() => {
    const before = known.current;
    known.current = definition.properties;
    const stored = pruneOverlay(savedView.config, app.storage.get(overlayKey));
    let next = stored;
    for (const { propertyId, from, to } of renamedOptions(before, definition.properties))
      next = renameOptionInView(next, propertyId, from, to);
    if (next !== stored) app.storage.set(overlayKey, next);
  }, [app, overlayKey, savedView.config, definition.properties]);
  const value = ((): ViewContextValue => {
    const fail = (title: string) => notifyError(app, title);
    // Read at call time: two patches in one frame both land.
    const currentOverlay = () => pruneOverlay(savedView.config, app.storage.get(overlayKey));
    const writeOverlay = (next: ViewOverlay) =>
      app.storage.set(overlayKey, isEmptyOverlay(next) ? null : next);
    const effective = view.config;
    const rowInput = (input: CreateRowInput = {}): CreateRowOp => {
      const common = {
        databaseId,
        title: input.title ?? "Untitled",
        ...(input.afterId ? { afterId: input.afterId } : {}),
      };
      // A personal filter or grouping: the page gets what the effective view implies (the
      // operation would read the saved view's), so it does not vanish from what the user sees.
      // The same for a "this page" filter: only this window knows which page the view is on.
      if (changesRows(overlay) || params.thisPage) {
        const values = impliedValues(effective.filter, definition.properties, {
          me: backend.info.userId,
          thisPage: params.thisPage ?? null,
        });
        groupedValues(
          definition.properties,
          [
            [effective.groupBy, input.group],
            [effective.subGroupBy, input.subGroup],
          ],
          values,
        );
        return { ...common, values: { ...values, ...input.values } };
      }
      return {
        ...common,
        viewId: savedView.id,
        values: input.values ?? {},
        ...(input.group !== undefined ? { group: input.group } : {}),
        ...(input.subGroup !== undefined ? { subGroup: input.subGroup } : {}),
      };
    };
    return {
      definition,
      view,
      databaseId,
      params,
      compact,
      fullWidth,
      updateView: (config, options) => {
        const { overlay: next, shared } = patchOverlay(savedView.config, currentOverlay(), config);
        writeOverlay(next);
        if (Object.keys(shared).length > 0) {
          void ops.database
            .updateView(
              { id: savedView.id, config: shared },
              {
                ...(options?.coalesce ? { coalesce: options.coalesce } : {}),
                label: options?.label ?? "Change view",
              },
            )
            .catch(fail("Could not change the view"));
        }
      },
      openRow: (id, gesture) =>
        app.openDoc(id, { mode: gesture ? app.modeFor(gesture) : "replace" }),
      peekRow: (id) => (peek ? peek.open(id) : app.openDoc(id, { mode: "split" })),
      closePeek: () => peek?.close(),
      rowInput,
      templates,
      defaultTemplateId,
      createRow: async (input = {}) => {
        const templateId = input.templateId === undefined ? defaultTemplateId : input.templateId;
        const row = await ops.database.createRow({
          ...rowInput(input),
          ...(templateId ? { templateId } : {}),
        });
        return row.id;
      },
      moveRow: async (input, options) => {
        const label = options?.label ?? "Move page";
        const order = input.beforeId
          ? { beforeId: input.beforeId }
          : input.afterId
            ? { afterId: input.afterId }
            : {};
        const regroups = input.group !== undefined || input.subGroup !== undefined;
        if (!regroups || !("groupBy" in overlay || "subGroupBy" in overlay)) {
          await ops.database.moveRow(
            {
              rowId: input.row.id,
              viewId: savedView.id,
              ...order,
              ...(input.group !== undefined ? { group: input.group } : {}),
              ...(input.fromGroup !== undefined ? { fromGroup: input.fromGroup } : {}),
              ...(input.subGroup !== undefined ? { subGroup: input.subGroup } : {}),
              ...(input.fromSubGroup !== undefined ? { fromSubGroup: input.fromSubGroup } : {}),
            },
            { label },
          );
          return;
        }
        // A personal grouping: set the effective group's value (and order) in one step.
        const change = groupMoveValues(definition.properties, input.row.properties, [
          { groupBy: effective.groupBy, key: input.group, from: input.fromGroup },
          { groupBy: effective.subGroupBy, key: input.subGroup, from: input.fromSubGroup },
        ]);
        if (!change) throw new Error("Pages cannot be moved between groups of a computed property");
        await backend.transaction(
          label,
          async (tx) => {
            if (input.beforeId || input.afterId) {
              await tx.database.moveRow({ rowId: input.row.id, ...order });
            }
            if (Object.keys(change.set).length > 0 || change.unset.length > 0) {
              await tx.database.setValues({
                databaseId,
                rowIds: [input.row.id],
                set: change.set,
                unset: change.unset,
              });
            }
          },
          { scope: tabId ?? app.historyScope() },
        );
      },
      savedView,
      overlay,
      edited: !isEmptyOverlay(overlay),
      saveView: async () => {
        const next = currentOverlay();
        if (isEmptyOverlay(next) || saveBlockedReason || savingFrom.current) return;
        // The overlay goes once the saved view has arrived (above): clearing it now would show
        // the view without these changes for a moment.
        savingFrom.current = savedView.config;
        try {
          await ops.database.updateView(
            { id: savedView.id, config: next },
            { label: "Save view for everyone" },
          );
        } catch (error) {
          savingFrom.current = null;
          fail("Could not save the view")(error);
        }
      },
      resetView: () => writeOverlay({}),
      saveBlockedReason,
    };
  })();
  return <Context value={value}>{children}</Context>;
}
