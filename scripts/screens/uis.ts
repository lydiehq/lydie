// The apps that draw the screens, for the ledger: where each screen is drawn, and why one of its
// Actions or Effects is left out.
export type Ui = {
  name: string;
  language: "ts" | "swift" | "kotlin";
  root: string;
  // By screen: the files and folders that draw it, dispatch its Actions and do its Effects.
  screens: Record<string, readonly string[]>;
  // By screen and Action or Effect: why it is not there.
  except?: Record<string, Record<string, string>>;
  // By screen and Action: the screen that does the same over this one.
  elsewhere?: Record<string, Record<string, string>>;
};

const IOS = "apps/ios/Sources/LydieApp";
const ANDROID = "apps/android/ui/src/main/kotlin/co/lydie/ui";
const NO_BOARD = "Boards are not drawn on Android yet.";
const NO_CALENDAR = "Calendars are not drawn on Android yet.";
const SHARED = "packages/plugin-api/src/screens/effects.ts";
const ACCOUNT = "plugins/account/src";
const NEWEST =
  "The web app is the server's own version, and says by itself when a newer one is there.";

export const uis: readonly Ui[] = [
  {
    name: "iOS (SwiftUI)",
    language: "swift",
    root: IOS,
    screens: {
      collection: [`${IOS}/Screens/Collection`],
      home: [`${IOS}/Screens/Home`],
      pageMenu: [`${IOS}/Screens/Page/PageBarMenu.swift`],
      rowActions: [`${IOS}/Shell/RowMenus.swift`],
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
    name: "Android (Compose)",
    language: "kotlin",
    root: ANDROID,
    screens: {
      home: [`${ANDROID}/screens/home`],
      trash: [`${ANDROID}/screens/trash`],
      signIn: [`${ANDROID}/screens/signin`],
      rowActions: [`${ANDROID}/shell/RowMenus.kt`, `${ANDROID}/shell/Shell.kt`],
      search: [`${ANDROID}/screens/search`],
      workspaces: [`${ANDROID}/screens/workspaces`],
      pageHead: ["PageScreen", "PageHeadView"].map((name) => `${ANDROID}/screens/page/${name}.kt`),
      pageProperties: [`${ANDROID}/screens/page/Properties.kt`],
      pageMenu: [`${ANDROID}/screens/page/PageBarMenu.kt`],
      inbox: [`${ANDROID}/screens/inbox`],
      movePage: [`${ANDROID}/screens/move/MovePageSheet.kt`],
      moveCard: [`${ANDROID}/screens/move/MoveCardSheet.kt`],
      editProperty: [`${ANDROID}/screens/property`],
      collection: [`${ANDROID}/screens/collection`],
    },
    except: {
      collection: {
        openView: "The sheet of the views is not here yet.",
        showColumns: NO_BOARD,
        showCards: NO_BOARD,
        showMore: NO_BOARD,
        dropCard: NO_BOARD,
        chooseColumn: NO_BOARD,
        showPeriod: NO_CALENDAR,
        pickDay: NO_CALENDAR,
        newPageOnDay: NO_CALENDAR,
      },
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
