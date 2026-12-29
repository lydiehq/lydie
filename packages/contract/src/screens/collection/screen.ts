import { effectiveDefault, newMenuItems } from "../../collection/index.ts";
import type { TemplateRef } from "../../collection/index.ts";
import type { DatabaseDefinition, GroupKey } from "../../database/index.ts";
import { createKeys } from "../keys.ts";
import { createRowMenus, withMenu } from "../pages/menus.ts";
import type { MenuPorts } from "../pages/menus.ts";
import { shared } from "../patch.ts";
import { createOutbox } from "../screen.ts";
import type { LiveEntry, LiveRows, Screen, Wait, Writer } from "../screen.ts";
import { WITHOUT_TEXT } from "../toast.ts";
import { boardBody } from "./board-body.ts";
import { toast } from "./body.ts";
import type { Body, BodyPorts, Shown } from "./body.ts";
import { calendarBody } from "./calendar-body.ts";
import type { CalendarBody } from "./calendar-body.ts";
import { chartBody } from "./chart-body.ts";
import { saveForEveryone, shownView } from "./choices.ts";
import type { Personal, ViewChoices } from "./choices.ts";
import { BLANK } from "./contract.ts";
import type {
  CollectionAction,
  CollectionBody,
  CollectionEffect,
  CollectionState,
} from "./contract.ts";
import { narrowing } from "./filter.ts";
import { listBody } from "./list-body.ts";
import type { LiveViews } from "./list.ts";
import { createRowPrefetch } from "./prefetch.ts";
import { openView } from "./query.ts";
import type { Asking } from "./query.ts";
import type { Names } from "./values.ts";
import { createRow } from "./writes.ts";
import type { NewRow } from "./writes.ts";

export type CollectionContext = Asking & {
  names: Names;
  canEdit: boolean;
  // A hosted workspace's page texts are not on this device.
  hosted: boolean;
};

export type CollectionPorts = {
  definition(id: string): LiveEntry<LiveRows<DatabaseDefinition>>;
  templates(id: string): LiveEntry<LiveRows<TemplateRef>>;
  views: LiveViews;
  context: LiveEntry<CollectionContext>;
  choices: ViewChoices;
  writer: Writer;
  // Has the text of these pages fetched, before one is opened.
  prefetch(ids: readonly string[]): void;
  newId(): string;
  wait: Wait;
  // Left out where the app draws no menus on rows.
  menus?: MenuPorts;
};

export type CollectionScreen = Screen<CollectionState, CollectionAction, CollectionEffect>;

type Kind = CollectionBody["kind"];
type Held = { viewId: string; kind: Kind; body: Body };

const NONE: CollectionBody = { kind: "none" };

type Row = { id: string; menu: string | null };
const rowsOf = (body: CollectionBody): readonly Row[] =>
  body.kind === "board"
    ? body.columns.flatMap((column) => column.cards)
    : "rows" in body
      ? body.rows
      : [];
function eachRow(body: CollectionBody, make: <R extends Row>(row: R) => R): CollectionBody {
  switch (body.kind) {
    case "board":
      return {
        ...body,
        columns: body.columns.map((column) => ({ ...column, cards: column.cards.map(make) })),
      };
    case "table":
      return { ...body, rows: body.rows.map(make) };
    case "list":
    case "calendar":
      return { ...body, rows: body.rows.map(make) };
    default:
      return body;
  }
}

// Reads nothing live until someone subscribes; its State is there at once all the same.
export function collectionScreen(id: string, ports: CollectionPorts): CollectionScreen {
  const listeners = new Set<() => void>();
  const outbox = createOutbox<CollectionEffect>();
  const prefetch = createRowPrefetch(ports.prefetch, ports.wait);
  let search = "";
  let shown: Shown | null = null;
  let held: Held | null = null;
  let offs: (() => void)[] | null = null;
  let offBody = () => {};
  let state: CollectionState | null = null;
  let stale = true;
  let closed = false;
  // A second tap while the first page is being made would make two.
  let creating = false;

  const changed = () => {
    stale = true;
    for (const listener of [...listeners]) listener();
  };

  const bodyPorts: BodyPorts = {
    views: ports.views,
    writer: ports.writer,
    wait: ports.wait,
    send: outbox.send,
    changed,
    keys: createKeys(),
    onScreen(ids) {
      if (shown && !shown.hasText) prefetch.show(ids);
    },
  };

  function bodyFor(next: Shown): Held {
    const { definition, view } = next;
    const isGrouped = definition.properties.some((p) => p.id === view.config.groupBy?.propertyId);
    const kind: Kind = view.type === "board" && !isGrouped ? "list" : view.type;
    if (held?.viewId === view.id && held.kind === kind) return held;
    const make = (): Body => {
      if (kind === "board") return boardBody(bodyPorts, next);
      if (kind === "calendar") return calendarBody(bodyPorts, next);
      if (kind === "chart") return chartBody(bodyPorts, next);
      return listBody(bodyPorts, kind === "table" ? "table" : "list", next);
    };
    return { viewId: view.id, kind, body: make() };
  }

  const definitionNow = () => ports.definition(id).getSnapshot();
  const savedNow = () => {
    const definition = definitionNow().data[0];
    const chosen = ports.choices.get(id);
    return definition && chosen ? openView(definition, chosen.viewId) : null;
  };

  const menus = createRowMenus(ports.menus, changed);
  const dressed = withMenu<Row>();
  const kind = "row" as const;
  function withMenus(body: CollectionBody): Pick<CollectionState, "body" | "menus"> {
    const offered = menus.read(rowsOf(body).map(({ id: page }) => ({ id: page, kind })));
    const dress = <R extends Row>(row: R) => dressed(row, offered.of({ id: row.id, kind })) as R;
    return { body: eachRow(body, dress), menus: offered.menus() };
  }

  // The view, its settings or whom it is for may be others.
  function refresh() {
    const definition = definitionNow().data[0];
    const saved = savedNow();
    if (!definition || !saved) {
      shown = null;
      held = null;
      offBody();
      offBody = () => {};
      return;
    }
    const { me, today, names, canEdit, hosted } = ports.context.getSnapshot();
    const { view, edited } = shownView(saved, ports.choices.get(id)?.personal[saved.id]);
    shown = {
      definition,
      view,
      edited,
      search,
      asking: { me, today },
      names,
      canEdit,
      hasText: !hosted,
    };
    const next = bodyFor(shown);
    if (next === held) held.body.show(shown);
    else {
      held = next;
      offBody();
      offBody = offs ? next.body.connect() : () => {};
    }
  }

  function connect() {
    let refreshing = false;
    const follow = () => {
      if (refreshing) return;
      refreshing = true;
      const saved = savedNow();
      if (saved) ports.choices.settle(saved);
      refresh();
      refreshing = false;
      changed();
    };
    offs = [
      ports.definition(id).subscribe(follow),
      ports.context.subscribe(follow),
      ports.choices.subscribe(follow),
      ports.templates(id).subscribe(changed),
    ];
    menus.follow();
    if (held) offBody = held.body.connect();
    void ports.choices.load(id);
    follow();
  }
  function disconnect() {
    for (const off of offs ?? []) off();
    offs = null;
    offBody();
    offBody = () => {};
    prefetch.close();
    menus.leave();
  }

  function work(): CollectionState {
    const { data, isLoading, error } = definitionNow();
    const definition = data[0];
    const none = {
      message: null,
      views: [],
      view: null,
      edited: false,
      canSave: false,
      narrowing: [],
      search,
      canAdd: false,
      templates: [],
      body: NONE,
      menus: [],
    };
    if (!definition) {
      if (isLoading) return { ...none, phase: "loading" };
      return error
        ? { ...none, phase: "failed", message: error.message }
        : { ...none, phase: "gone" };
    }
    if (!ports.choices.get(id)) return { ...none, phase: "loading" };
    const about = {
      ...none,
      phase: "ready" as const,
      views: definition.views.map(({ id: viewId, name, type }) => ({ id: viewId, name, type })),
    };
    if (!shown || !held) return about;
    const { view, edited, names, canEdit } = shown;
    const templates = ports.templates(id).getSnapshot().data;
    const start = effectiveDefault(templates, definition.database.config.defaultTemplateId);
    return {
      ...about,
      view: view.id,
      edited,
      canSave: edited && canEdit,
      narrowing: narrowing(view, definition.properties, names),
      canAdd: canEdit,
      templates:
        !canEdit || templates.length === 0
          ? []
          : newMenuItems(templates, start).flatMap((item) => {
              // Templates are made and changed on the desktop.
              if (item.kind === "blank")
                return [{ id: BLANK, name: "Empty page", isDefault: item.isDefault }];
              return item.kind === "template"
                ? [{ id: item.id, name: item.name, isDefault: item.isDefault }]
                : [];
            }),
      ...withMenus(held.body.state()),
    };
  }

  const loadedTemplates = () =>
    new Promise<readonly TemplateRef[]>((resolve) => {
      const entry = ports.templates(id);
      let off = () => {};
      const look = () => {
        const { data, isLoading } = entry.getSnapshot();
        if (isLoading) return false;
        off();
        resolve(data);
        return true;
      };
      if (!look()) off = entry.subscribe(look);
    });

  function newPage(options: Pick<NewRow, "group" | "values" | "templateId">) {
    if (!shown || !shown.canEdit || creating) return;
    creating = true;
    outbox.send({ type: "haptic", style: "selection" });
    const { definition, view, edited, asking, hasText } = shown;
    const { id: page, created } = createRow(
      {
        writer: ports.writer,
        newId: ports.newId,
        templates: loadedTemplates,
        templatesHaveNoText: !hasText,
      },
      definition,
      { view, edited, me: asking.me, ...options },
    );
    created
      .then(
        ({ withoutText }) => {
          outbox.send({ type: "openPage", page, isNew: true });
          if (withoutText) outbox.send(WITHOUT_TEXT);
        },
        (error: unknown) => outbox.send(toast("Could not make a page", error)),
      )
      .finally(() => {
        creating = false;
      });
  }

  function change(patch: Personal | null) {
    const saved = savedNow();
    if (saved) ports.choices.change(saved, patch);
    if (!offs) refresh();
  }

  // The pages that State has.
  const has = (page: string) => {
    if (!held) return false;
    const body = held.body.state();
    if (body.kind === "board")
      return body.columns.some(({ cards }) => cards.some((card) => card.id === page));
    return "rows" in body && body.rows.some((row) => row.id === page);
  };

  function dispatch(action: CollectionAction) {
    if (closed || !shown) return;
    switch (action.type) {
      case "openView":
        if (!shown.definition.views.some((view) => view.id === action.view)) return;
        ports.choices.choose(id, action.view);
        if (!offs) refresh();
        return;
      case "showViews":
        outbox.send({ type: "showViews" });
        return;
      case "showOptions":
        if (action.property) {
          const body = held?.body.state();
          const columns = body?.kind === "table" ? body.columns : [];
          if (!columns.some((column) => column.id === action.property)) return;
        }
        outbox.send({
          type: "showOptions",
          view: shown.view.id,
          property: action.property ?? null,
        });
        return;
      case "search":
        if (action.text.trim() === search) return;
        search = action.text.trim();
        refresh();
        changed();
        return;
      case "resetView":
        if (shown.edited) change(null);
        return;
      case "saveView": {
        const saved = savedNow();
        if (!saved || !shown.edited || !shown.canEdit) return;
        saveForEveryone(ports.writer, saved, shown.view).catch((error: unknown) =>
          outbox.send(toast("Could not save the view", error)),
        );
        return;
      }
      case "pressPage":
        if (has(action.page)) outbox.send({ type: "preparePage", page: action.page });
        return;
      case "openPage":
        if (has(action.page)) outbox.send({ type: "openPage", page: action.page, isNew: false });
        return;
      case "newPage": {
        const { section = null, template = null } = action;
        const body = held?.body.state();
        const places =
          body?.kind === "board" ? body.columns : body && "sections" in body ? body.sections : [];
        if (section !== null && !places.some((place) => place.id === section)) return;
        const isTemplate = ports
          .templates(id)
          .getSnapshot()
          .data.some((each) => each.id === template);
        if (template !== null && template !== BLANK && !isTemplate) return;
        newPage({
          ...(section === null ? {} : { group: JSON.parse(section) as GroupKey }),
          ...(template === null ? {} : { templateId: template === BLANK ? null : template }),
        });
        return;
      }
      case "newPageOnDay": {
        const values = held?.kind === "calendar" ? (held.body as CalendarBody).dayValue() : null;
        if (values) newPage({ values });
        return;
      }
      default:
        held?.body.act(action);
    }
  }

  refresh();
  return {
    get state() {
      if (stale || !state) {
        stale = false;
        const next = work();
        state = state ? shared(state, next) : next;
      }
      return state;
    },
    dispatch,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      if (listeners.size === 1) connect();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) disconnect();
      };
    },
    onEffect: outbox.onEffect,
    close() {
      closed = true;
      if (offs) disconnect();
      listeners.clear();
    },
  };
}
