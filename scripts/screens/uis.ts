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

const SHARED = "packages/plugin-api/src/screens/effects.ts";
const ACCOUNT = "plugins/account/src";
const NEWEST =
  "The web app is the server's own version, and says by itself when a newer one is there.";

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
    except: {
      viewOptions: {
        placeColumn: "It has buttons that move one step, and is not worked on any more.",
        placeGroup: "It has buttons that move one step, and is not worked on any more.",
      },
    },
    elsewhere: {
      collection: {
        saveView: "viewOptions",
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
      pageMenu: [`${IOS}/Shell/RowMenus.swift`, `${IOS}/Screens/Page/PageScreen.swift`],
      search: [`${IOS}/Screens/Search`],
      pageHead: ["PageScreen", "PageHeadView", "PropertyLineRow"].map(
        (name) => `${IOS}/Screens/Page/${name}.swift`,
      ),
      pageProperties: [`${IOS}/Screens/Page/PropertyLineRow.swift`],
      workspaces: [`${IOS}/Screens/Workspaces`],
      signIn: [`${IOS}/Screens/SignIn`],
      deleteAccount: [`${IOS}/Screens/DeleteAccount`],
      movePage: [`${IOS}/Screens/MovePage`],
      trash: [`${IOS}/Screens/Trash`],
      captures: [`${IOS}/Screens/Captures`],
      editProperty: [`${IOS}/Screens/EditProperty`],
      collectionViews: [`${IOS}/Screens/CollectionViews`],
      viewOptions: [`${IOS}/Screens/ViewOptions`],
      moveCard: [`${IOS}/Screens/MoveCard`],
      inbox: [`${IOS}/Screens/Inbox`],
      comments: [`${IOS}/Screens/Comments`],
    },
    elsewhere: { collection: { openView: "collectionViews" } },
    except: {
      pageHead: {
        openMenu: "The system's menu opens where the title is pressed, without the core.",
      },
    },
  },
  {
    name: "Web",
    language: "ts",
    root: "plugins",
    screens: {
      trash: ["plugins/trash/src", SHARED],
      search: ["plugins/search/src"],
      signIn: [`${ACCOUNT}/screens.ts`, `${ACCOUNT}/SignInDialog.tsx`],
      deleteAccount: [`${ACCOUNT}/screens.ts`, `${ACCOUNT}/DeleteAccountDialog.tsx`, SHARED],
      comments: ["plugins/threads/src"],
    },
    except: {
      signIn: { update: NEWEST },
      deleteAccount: { update: NEWEST },
    },
  },
];
