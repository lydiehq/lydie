// What each screen's State offers: the Actions a shell that draws it could let someone take. Read from the
// contracts' words and not from the drivers, or it would say of a driver what the driver says.
import { PageActionId } from "@lydie/contract/screens";
import type {
  CapturesState,
  CollectionBody,
  CollectionState,
  CollectionViewsState,
  CommentsState,
  CommentsThread,
  DeleteAccountState,
  EditPropertyState,
  HomeState,
  InboxState,
  MoveCardState,
  MovePageState,
  PageHeadState,
  PageMenuState,
  PagePropertiesState,
  PropertyLine,
  RowActionsState,
  SearchState,
  SignInState,
  TrashState,
  ViewOptionsState,
  WorkspacesState,
} from "@lydie/contract/screens";

type Action = { type: string } & Record<string, unknown>;
// `may`: it can rightly do nothing, as picking what is picked.
export type Offer = { action: Action; may?: true };

// What the shell was asked for and has not answered.
export type Shell = {
  asks: Set<string>;
  // "Undo" in toasts that show.
  undo: Set<string>;
  // Those of any screen, by the step they take back.
  steps: Set<string>;
  // The pages in lists elsewhere, for the screen that takes what is chosen there.
  pages: readonly string[];
};

const TEXTS = ["", " trip ", "Zebra", "tent", "Ünï", "3", "soon", "a\nb", "x".repeat(300)];
export const SECRETS = { password: "correct-horse-battery", code: "731946" };

const CHOICES = PageActionId.options;

const does = (type: string, more: Record<string, unknown> = {}): Offer => ({
  action: { type, ...more },
});
const may = (type: string, more: Record<string, unknown> = {}): Offer => ({
  ...does(type, more),
  may: true,
});
const answers = ({ asks }: Shell): Offer[] =>
  [...asks].flatMap((ask) => [
    may("answer", { ask, yes: true }),
    may("answer", { ask, yes: false }),
  ]);
// Once more too: it was undone by then.
const waysBack = ({ steps }: Shell): Offer[] => [...steps].map((step) => may("undoStep", { step }));
const typed = (type: string, more: Record<string, unknown> = {}) =>
  TEXTS.map((text) => may(type, { ...more, text }));
const when = (on: unknown, ...offers: Offer[]): Offer[] => (on ? offers : []);

const lines = (properties: readonly PropertyLine[]): Offer[] =>
  properties.flatMap(({ id: property, edit, enabled, busy, link }) => [
    ...when(edit === "open", does("pressProperty", { property })),
    ...when(
      (edit === "toggle" || edit === "run") && enabled && !busy,
      does("pressProperty", { property }),
    ),
    ...(edit === "type" ? typed("writeProperty", { property }) : []),
    ...when(link, does("openAddress", { property })),
  ]);

const bodyOf = (body: CollectionBody, canEdit: boolean): Offer[] => {
  switch (body.kind) {
    case "none":
    case "chart":
      return [];
    case "list":
    case "table": {
      const { check } = body.kind === "list" ? body : { check: null };
      const columns = body.kind === "table" ? body.columns : [];
      return [
        ...[0, 10, 60].map((start) => may("showItems", { start, end: start + 12 })),
        ...body.sections.flatMap(({ id: section }) => [
          does("toggleSection", { section }),
          ...when(body.canAddToSection, does("newPage", { section })),
        ]),
        ...when(body.canAdd, does("newPage")),
        ...body.rows.flatMap(({ id: page }) => [
          does("pressPage", { page }),
          does("openPage", { page }),
          ...when(check && canEdit, does("pressCell", { page, property: check?.id })),
          ...columns.flatMap(({ id: property, press, enabled }) =>
            press === "run" && !enabled ? [] : [may("pressCell", { page, property })],
          ),
        ]),
      ];
    }
    case "board":
      return [
        may("showColumns", { last: body.columns.length }),
        may("showCards", { ids: body.columns.flatMap(({ cards }) => cards.map(({ id }) => id)) }),
        ...body.columns.flatMap(({ id: from, cards, more }) => [
          ...when(more > 0, does("showMore", { column: from })),
          ...when(body.canMove, does("newPage", { section: from })),
          ...cards.flatMap(({ id: card }) => [
            does("pressPage", { page: card }),
            does("openPage", { page: card }),
            ...when(body.canMove, does("chooseColumn", { card, from })),
            ...(body.canMove
              ? body.columns.flatMap(({ id: to }) => [
                  ...[0, 1, 9].map((index) => may("dropCard", { card, from, to, index })),
                ])
              : []),
          ]),
        ]),
      ];
    case "calendar":
      return [
        ...[-1, 0, 1, 5].map((period) => may("showPeriod", { period })),
        ...body.days.map(({ id: day }) => may("pickDay", { day })),
        ...when(body.canAdd, does("newPageOnDay")),
        ...body.rows.flatMap(({ id: page }) => [
          does("pressPage", { page }),
          does("openPage", { page }),
          ...when(body.check && canEdit, does("pressCell", { page, property: body.check?.id })),
        ]),
      ];
  }
};

const threads = (list: readonly CommentsThread[]): Offer[] =>
  list.flatMap((thread) => [
    ...when(!thread.open, does("openThread", { thread: thread.id })),
    ...(thread.reply ? typed("typeComment", { thread: thread.id }) : []),
    ...when(thread.reply?.canSend, does("sendComment", { thread: thread.id })),
    ...when(thread.resolve, does("resolveThread", { thread: thread.id })),
    ...[thread, ...thread.replies].flatMap(({ id, canEdit, edit, canDelete }) => [
      ...when(canEdit, does("editComment", { comment: id })),
      ...(edit ? typed("typeEdit", { comment: id }) : []),
      ...when(edit?.canSend, does("saveEdit", { comment: id })),
      ...when(edit && !edit.busy, does("cancelEdit", { comment: id })),
      ...when(canDelete, does("deleteComment", { comment: id })),
    ]),
  ]);

type Tables = { [screen: string]: (state: never, shell: Shell) => Offer[] };

export const offers: Tables = {
  collection: (s: CollectionState) =>
    s.phase !== "ready"
      ? []
      : [
          ...s.views.map(({ id: view }) => may("openView", { view })),
          does("showViews"),
          ...when(s.view, does("showOptions")),
          ...typed("search"),
          ...when(s.edited, does("resetView")),
          ...when(s.canSave, does("saveView")),
          ...(s.body.kind === "table"
            ? s.body.columns.flatMap(({ id: propertyId }) => [
                does("showOptions", { property: propertyId }),
              ])
            : []),
          ...when(
            s.canAdd,
            does("newPage"),
            ...s.templates.map(({ id }) => does("newPage", { template: id })),
          ),
          ...bodyOf(s.body, s.canAdd),
        ],
  collectionViews: (s: CollectionViewsState) =>
    s.views.map(({ id: view }) => does("pickView", { view })),
  moveCard: (s: MoveCardState, shell) => [
    ...s.groups.map(({ id: group }) => does("pickGroup", { group })),
    ...waysBack(shell),
  ],
  viewOptions({ phase, page, canGoBack, edited }: ViewOptionsState) {
    if (phase !== "ready" || !page) return [];
    const arranged = (list: readonly { id: string }[], kind: "Column" | "Group") => {
      const key = kind === "Column" ? "property" : "group";
      return (list as Extract<typeof page, { kind: "columns" }>["columns"]).flatMap((each) => [
        ...when(each.canToggle, does(`show${kind}`, { [key]: each.id, shown: !each.shown })),
        ...when(each.canMoveUp, does(`step${kind}`, { [key]: each.id, by: "up" })),
        ...when(each.canMoveDown, does(`step${kind}`, { [key]: each.id, by: "down" })),
        ...when(
          each.canMoveUp || each.canMoveDown,
          may(`place${kind}`, { [key]: each.id }),
          ...list.map(({ id }) => may(`place${kind}`, { [key]: each.id, before: id })),
        ),
      ]);
    };
    const inPage = (): Offer[] => {
      switch (page.kind) {
        case "all":
          return [
            ...when(page.canAddFilter, does("addFilter")),
            does("addSort"),
            ...when(page.properties, does("openColumns")),
            ...when(page.grouping, does("openGrouping")),
            ...page.filters.flatMap(({ index, editable }) => [
              does("removeFilter", { index }),
              ...when(editable, does("openFilter", { index })),
            ]),
            ...page.sorts.flatMap(({ property }) => [
              does("turnSort", { property }),
              does("removeSort", { property }),
            ]),
          ];
        case "properties":
          return page.properties.map(({ id: property }) => does("pickProperty", { property }));
        case "columns":
          return arranged(page.columns, "Column");
        case "grouping":
          return [
            ...when(page.nothing, may("groupBy", { property: null })),
            ...page.properties.map(({ id: property }) => may("groupBy", { property })),
            ...page.buckets.map(({ id: bucket }) => may("pickBucket", { bucket })),
            ...page.directions.map(({ id: direction }) => may("pickDirection", { direction })),
            ...when(page.hidesEmpty !== null, does("toggleEmpty")),
            ...arranged(page.groups, "Group"),
          ];
        case "property":
          return [
            ...(page.canSort
              ? ["asc", "desc"].map((direction) => does("sortProperty", { direction }))
              : []),
            ...when(page.filter, does("filterProperty")),
          ];
        case "condition": {
          const { value } = page;
          return [
            ...page.operators.map(({ id: operator }) => may("pickOperator", { operator })),
            ...(value.kind === "choices"
              ? value.choices.map(({ id }) => may("pickValue", { value: id }))
              : []),
            ...when(value.kind === "choices" && value.day, may("pickDay", { day: "2027-01-08" })),
            ...(value.kind === "text" ? typed("typeValue") : []),
            ...when(page.canRemove, does("removeCondition")),
          ];
        }
      }
    };
    return [
      ...when(canGoBack, does("goBack")),
      ...inPage(),
      ...when(edited, does("resetView")),
      ...when(edited?.canSave && !edited.saving, does("saveView")),
    ];
  },
  home(s: HomeState, shell) {
    const sections = s.sections.filter(({ kind }) => kind === "pages");
    const pages = sections.flatMap(({ entries }) =>
      entries.flatMap((entry) => (entry.kind === "page" ? [entry] : [])),
    );
    return [
      does("newPage"),
      does("openTrash"),
      ...when(s.canSwitch, does("openWorkspaces")),
      ...when(s.inbox, does("openInbox")),
      ...when(s.notice?.pressable, does("openNotice")),
      ...waysBack(shell),
      ...answers(shell),
      ...s.sections.flatMap((section) => [
        ...when(section.title, does("toggleSection", { section: section.id })),
        ...when(section.canAdd, does("newPage", { section: section.id })),
        ...section.entries.flatMap((entry) =>
          entry.kind === "more"
            ? [does("showMore", { entry: entry.id })]
            : [
                does("pressPage", { page: entry.id }),
                does("openPage", { page: entry.id }),
                ...when(
                  section.kind === "pages" && entry.expanded !== null,
                  does("togglePage", { page: entry.id }),
                ),
              ],
        ),
      ]),
      ...pages.flatMap(({ id: page }) => [
        may("stepPage", { page, by: "up" }),
        may("stepPage", { page, by: "down" }),
        ...sections.flatMap((section) => [
          ...when(section.canArrange, may("dropPage", { page, section: section.id })),
          ...section.entries.flatMap((entry) =>
            entry.kind === "page"
              ? [may("dropPage", { page, section: section.id, parent: entry.id })]
              : [],
          ),
        ]),
      ]),
    ];
  },
  pageMenu: (s: PageMenuState, shell) => [
    // Under a swipe, before it is known what they may do.
    ...(s.phase === "loading"
      ? ["open", "rename", "favorite", "move", "trash"].map((action) => may("choose", { action }))
      : []),
    ...when(s.phase === "ready", ...s.actions.map(({ id: action }) => does("choose", { action }))),
    ...s.above.map(({ id: page }) => does("goUp", { page })),
    ...(s.phase === "loading" || s.actions.some(({ id }) => id === "rename")
      ? TEXTS.map((title) => may("rename", { title }))
      : []),
    ...[...shell.undo].map(() => may("undo")),
    ...waysBack(shell),
    ...answers(shell),
  ],
  // Its State says nothing: what a page offers is said by the list, and may have changed since.
  rowActions: (_: RowActionsState, shell) => [
    ...shell.pages.flatMap((page) => [
      ...CHOICES.map((action) => may("choose", { page, action })),
      ...TEXTS.map((title) => may("rename", { page, title })),
    ]),
    ...waysBack(shell),
    ...answers(shell),
  ],
  pageHead: (s: PageHeadState) =>
    s.phase !== "ready"
      ? // Its field goes with the page, and what was typed is still tried.
        [may("leaveTitle")]
      : [
          may("leaveTitle"),
          ...(s.canEdit ? typed("typeTitle") : []),
          ...when(s.more, does("showProperties")),
          does("openMenu"),
          ...when(s.canAddInside, does("newPageInside")),
          ...lines(s.properties),
        ],
  pageProperties: (s: PagePropertiesState) => lines(s.properties),
  editProperty({ editor }: EditPropertyState) {
    switch (editor?.kind) {
      case "choices":
        return [
          ...typed("search"),
          ...editor.choices.map(({ id: choice }) => does("pickChoice", { choice })),
          ...when(editor.create, does("createChoice")),
          ...when(editor.other, does("toggleOther")),
        ];
      case "date":
        return [
          ...["2027-01-05", "2027-01-08", "2026-12-31"].map((day) => may("pickDay", { day })),
          may("pickToday"),
          ...when(editor.end, may("pickEnd", { end: "start" }), may("pickEnd", { end: "end" })),
          ...when(editor.ranged !== null, may("setRanged", { on: !editor.ranged })),
          ...editor.times.flatMap(({ end, enabled }) =>
            enabled
              ? ["9:30", "2 pm", "25:00", ""].map((text) => may("typeTime", { end, text }))
              : [],
          ),
          ...when(editor.canClear, does("clear")),
        ];
      case "text":
        return typed("writeText");
      default:
        return [];
    }
  },
  movePage: (s: MovePageState, shell) => [
    ...typed("search"),
    ...when(s.retry, does("retry")),
    ...waysBack(shell),
    ...answers(shell),
    ...(s.moving ? [] : s.found.map(({ id: page }) => does("pickPage", { page }))),
    ...s.sections.flatMap(({ id: section, title, top, entries }) => [
      ...when(title, does("toggleSection", { section })),
      ...when(top && !s.moving, does("pickTop", { section })),
      ...entries.flatMap((entry) =>
        entry.kind === "more"
          ? [does("showMore", { entry: entry.id })]
          : [
              ...when(entry.expanded !== null, does("togglePage", { page: entry.id })),
              ...when(!entry.disabled && !s.moving, does("pickPage", { page: entry.id })),
            ],
      ),
    ]),
  ],
  trash: (s: TrashState, shell) => [
    may("refresh"),
    ...answers(shell),
    ...when(s.canEmpty && !s.busy, does("empty")),
    ...(s.busy
      ? []
      : s.entries.flatMap(({ id: entry, canRestore, canDelete }) => [
          ...when(canRestore, does("restore", { entry })),
          ...when(canDelete, does("delete", { entry })),
        ])),
  ],
  search: (s: SearchState) => [
    ...typed("search"),
    ...when(s.retry, does("retry")),
    ...when(s.create, does("createPage")),
    ...s.hits.flatMap(({ id: page }) => [does("pressPage", { page }), does("openPage", { page })]),
  ],
  inbox: (s: InboxState) => [
    ...when(s.canReadAll, does("readAll")),
    ...when(s.offer, does("pressOffer")),
    ...s.items.flatMap(({ id: item }) => [does("pressItem", { item }), does("openItem", { item })]),
  ],
  comments: (s: CommentsState, shell) => [
    ...(s.compose ? typed("typeComment", { thread: null }) : []),
    ...when(s.compose?.canSend, does("sendComment", { thread: null })),
    ...threads(s.threads),
    ...threads(s.resolved?.threads ?? []),
    ...when(s.resolved?.canToggle, does("toggleResolved")),
    ...[...shell.undo].map((comment) => may("undoDelete", { comment })),
  ],
  workspaces: (s: WorkspacesState, shell) => [
    ...s.workspaces.map(({ id: workspace }) => does("pickWorkspace", { workspace })),
    ...when(s.retry, does("retry")),
    ...when(s.update, does("update")),
    ...when(s.refused, does("dismissRefused")),
    ...s.kept.flatMap(({ id: text }) => [
      does("shareText", { text }),
      does("deleteText", { text }),
    ]),
    ...when(s.signIn, does("signIn")),
    ...when(s.canSignOut && !s.signingOut, does("signOut")),
    ...when(s.waiting, does("openCaptures")),
    ...when(s.deleteAccount, does("deleteAccount")),
    ...answers(shell),
  ],
  signIn(s: SignInState) {
    const { password, code } = SECRETS;
    if (s.pending) return when(s.update, does("update"));
    return [
      ...s.providers.map((provider) => does("useProvider", { provider })),
      ...when(s.step === "password", does("signIn", { email: "ada@example.com", password })),
      ...when(s.step !== "password", does("verify", { code })),
      ...when(s.other, does("useOther")),
      ...when(s.update, does("update")),
    ];
  },
  deleteAccount: (s: DeleteAccountState, shell) => [
    ...when(s.retry, does("retry")),
    ...when(s.update, does("update")),
    ...when(
      s.phase === "ready" && !s.pending && s.notes.length > 0,
      does("deleteAccount", {
        password: s.password ? SECRETS.password : null,
        code: s.code ? SECRETS.code : null,
      }),
    ),
    ...answers(shell),
  ],
  captures: (s: CapturesState, shell) => [
    ...when(s.retry && !s.busy, does("retry")),
    ...(s.busy
      ? []
      : s.items.flatMap(({ id: item, redirect }) => [
          ...when(redirect, does("redirectItem", { item })),
          does("deleteItem", { item }),
        ])),
    ...answers(shell),
  ],
};
