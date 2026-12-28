// The apps that draw the screens, for the ledger: where each screen is drawn, and why one of its
// Actions or Effects is left out.
export type Ui = {
  name: string;
  language: "ts" | "swift";
  root: string;
  // By screen: the files and folders that draw it, dispatch its Actions and do its Effects.
  screens: Record<string, readonly string[]>;
  // By screen and Action or Effect: why it is not there.
  except?: Record<string, Record<string, string>>;
  // By screen and Action: the screen that does the same over this one.
  elsewhere?: Record<string, Record<string, string>>;
};

const PHONE = "apps/mobile/src";
const IOS = "apps/ios/Sources/LydieApp";
const collection = (...parts: string[]) =>
  parts.map((part) => `${PHONE}/components/collection/Collection${part}.tsx`);

const properties = (...names: string[]) =>
  names.map((name) => `${PHONE}/components/property/${name}`);

export const uis: readonly Ui[] = [
  {
    name: "Phone (React Native)",
    language: "ts",
    root: PHONE,
    screens: {
      collection: [
        ...collection("Screen", "Board", "Calendar", "Card", "List", "Row", "Table"),
        `${PHONE}/components/collection/TableRow.tsx`,
        `${PHONE}/components/collection/ViewBar.tsx`,
        `${PHONE}/components/collection/use-rows-on-screen.ts`,
      ],
      collectionViews: [`${PHONE}/app/collection-views.tsx`],
      viewOptions: [
        ...["FilterSheet", "ConditionEditor", "GroupEditor"].map(
          (name) => `${PHONE}/components/collection/${name}.tsx`,
        ),
      ],
      moveCard: [`${PHONE}/app/move.tsx`],
      home: [
        `${PHONE}/app/index.tsx`,
        `${PHONE}/components/TreeList.tsx`,
        `${PHONE}/components/use-tree-drag.ts`,
        `${PHONE}/components/effects.ts`,
      ],
      pageMenu: [
        `${PHONE}/app/page-menu.tsx`,
        `${PHONE}/components/use-page-menu.ts`,
        `${PHONE}/components/PageMenu.tsx`,
        `${PHONE}/components/effects.ts`,
      ],
      pageHead: [
        `${PHONE}/components/use-page-head.ts`,
        `${PHONE}/components/PageBar.tsx`,
        `${PHONE}/components/PageTitle.tsx`,
        ...properties("PropertiesHead.tsx", "PropertyRow.tsx", "use-property-effects.ts"),
      ],
      pageProperties: properties("PropertyRow.tsx", "use-property-effects.ts"),
      editProperty: [
        `${PHONE}/app/property.tsx`,
        ...properties("PropertySheet.tsx", "DateSheet.tsx"),
      ],
      movePage: [`${PHONE}/app/move-page.tsx`, `${PHONE}/components/effects.ts`],
      trash: [`${PHONE}/app/trash.tsx`, `${PHONE}/components/effects.ts`],
      workspaces: [`${PHONE}/app/account.tsx`, `${PHONE}/components/effects.ts`],
      signIn: [`${PHONE}/app/sign-in.tsx`],
      deleteAccount: [`${PHONE}/app/delete-account.tsx`, `${PHONE}/components/effects.ts`],
      captures: [`${PHONE}/app/capture.tsx`, `${PHONE}/components/effects.ts`],
      inbox: [`${PHONE}/app/inbox.tsx`],
      comments: [
        `${PHONE}/components/threads/CommentsSheet.tsx`,
        `${PHONE}/components/threads/ThreadCard.tsx`,
      ],
      search: [`${PHONE}/components/SearchResults.tsx`, `${PHONE}/core/page-hooks.ts`],
    },
    elsewhere: {
      collection: {
        setFilter: "viewOptions",
        setSorts: "viewOptions",
        setGrouping: "viewOptions",
        setColumns: "viewOptions",
        saveView: "viewOptions",
        moveCard: "moveCard",
      },
    },
  },
  {
    name: "iOS (SwiftUI)",
    language: "swift",
    root: IOS,
    screens: {
      collection: [`${IOS}/Screens/Collection`],
      home: [`${IOS}/Screens/Home`],
      pageMenu: [`${IOS}/Shell/RowMenus.swift`],
      search: [`${IOS}/Screens/Search`],
    },
    except: {
      collection: {
        openView: "The sheet of views does it (collectionViews), which is not built yet.",
        setFilter: "The sheet of view options does it (viewOptions), which is not built yet.",
        setSorts: "The sheet of view options does it (viewOptions), which is not built yet.",
        setGrouping: "The sheet of view options does it (viewOptions), which is not built yet.",
        setColumns: "The sheet of view options does it (viewOptions), which is not built yet.",
        moveCard: "The sheet for moving a card does it (moveCard), which is not built yet.",
      },
      pageMenu: { goUp: "Only a page's own menu offers it, which comes with the page's screen." },
    },
  },
  { name: "Web", language: "ts", root: "plugins", screens: {} },
];
