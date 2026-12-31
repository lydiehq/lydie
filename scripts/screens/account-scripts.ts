// The account's screens, and what other apps sent that is not saved yet. The server's answers are the
// script's: `server.answers`, one for each thing that is asked of it in turn.
import type {
  CapturesAction,
  CapturesState,
  DeleteAccountAction,
  DeleteAccountState,
  SignInAction,
  SignInState,
  Step,
  WorkspacesAction,
  WorkspacesState,
} from "@lydie/contract/screens";

import { writtenScript } from "./written.ts";
import type { WrittenScript } from "./written.ts";

const names = {};
const offline: Step = { do: "fail", what: "server", message: "Offline" };
const hold: Step = { do: "hold", what: "server" };
const release: Step = { do: "release" };
const set = (context: Record<string, unknown>): Step => ({ do: "context", set: context });

const synced = {
  state: "synced",
  pendingOperations: 0,
  rejected: 0,
  outdated: false,
  awaitingFirstSync: false,
};
const UPDATE = "! Update Lydie";

// ---

export function readWorkspaces(state: WorkspacesState): string[] {
  const { workspaces, heading, loading, message, retry, update, sync, refused, kept } = state;
  const { account, signIn, canSignOut, signingOut, waiting, diagnostics, deleteAccount } = state;
  const line = ({ name, selected }: WorkspacesState["workspaces"][number]) =>
    `${name}${selected ? " ✓" : ""}`;
  return [
    ...workspaces.slice(0, 1).map(line),
    ...(heading ? [`# ${heading}`] : []),
    ...workspaces.slice(1).map(line),
    ...(loading ? ["(loading)"] : []),
    ...(message ? [`(${message})`] : []),
    ...(retry ? [`<${retry}>`] : []),
    ...(update ? [`! ${update.button}`] : []),
    ...(sync ? [sync] : []),
    ...(refused ? [...refused.reasons.map((reason) => `✗ ${reason}`), `<${refused.button}>`] : []),
    ...kept.map(({ text }) => `= ${text}`),
    ...(account ? [account] : []),
    [
      ...(signIn ? [signIn] : []),
      ...(canSignOut ? [`Sign out${signingOut ? " …" : ""}`] : []),
      ...(deleteAccount ? [deleteAccount] : []),
    ].join(", "),
    ...(waiting ? [`<${waiting}>`] : []),
    ...diagnostics.map((line) => `| ${line}`),
  ];
}

const workspaces = (action: WorkspacesAction): Step => ({ do: "dispatch", action });
const ada = { status: "signed-in", id: "u1", email: "ada@example.com" };
const phone = {
  account: ada,
  open: null,
  sync: null,
  outdated: false,
  refused: [],
  kept: [],
  waiting: 0,
  diagnostics: [],
};
const hosted = { ...phone, open: "w1", sync: synced };
const both = {
  workspaces: [
    { id: "w1", name: "Acme" },
    { id: "w2", name: "Home" },
  ],
};
const OUT = "Sign out, Delete account…";
const ADA = "Signed in as ada@example.com";
const inAcme = (...between: string[]) => [
  "Notes on this phone",
  "# Lydie Cloud",
  "Acme ✓",
  "Home",
  ...between,
  ADA,
  OUT,
];

export const workspacesScripts: WrittenScript[] = [
  writtenScript("workspaces", "switch", "from the notes on this phone to a workspace and back", {
    context: phone,
    names,
    server: both,
    seed: [],
    start: ["Notes on this phone ✓", "# Lydie Cloud", "Acme", "Home", ADA, OUT],
    steps: [
      // Already there.
      [workspaces({ type: "pickWorkspace" }), undefined, ["goHome"]],
      [
        workspaces({ type: "pickWorkspace", workspace: "w1" }),
        ["Notes on this phone", "# Lydie Cloud", "Acme ✓", "Home", ADA, OUT],
        ["goHome"],
      ],
      [set({ sync: synced }), inAcme("Synced")],
      [offline],
      [
        workspaces({ type: "pickWorkspace", workspace: "w2" }),
        undefined,
        ["goHome", "toast error Could not switch: Offline"],
      ],
      // Nothing to see there.
      [workspaces({ type: "openCaptures" })],
      [set({ waiting: 2 }), [...inAcme("Synced"), "<2 shared items are not saved>"]],
      [workspaces({ type: "openCaptures" }), undefined, ["openCaptures"]],
      [
        set({
          waiting: 0,
          sync: { ...synced, state: "error", reason: "download", pendingOperations: 2 },
          diagnostics: ["2026-12-28 21:58:03  download  401 PSYNC_S2103  2 waiting"],
        }),
        [
          ...inAcme(
            "Could not sync. Lydie tries again by itself. 2 changes are kept on this phone until then.",
          ),
          "| 2026-12-28 21:58:03  download  401 PSYNC_S2103  2 waiting",
        ],
      ],
      [
        workspaces({ type: "deleteAccount" }),
        undefined,
        ["openLink https://notes.example/settings/account Could not open the page"],
      ],
    ],
  }),
  writtenScript("workspaces", "signed-out", "nobody signed in, then somebody, then no more", {
    context: { ...phone, account: null },
    names,
    server: both,
    seed: [],
    start: ["Notes on this phone ✓", "Sign in to Lydie Cloud"],
    steps: [
      [workspaces({ type: "signIn" }), undefined, ["signIn"]],
      [workspaces({ type: "deleteAccount" })],
      [set({ account: ada }), ["Notes on this phone ✓", "# Lydie Cloud", "Acme", "Home", ADA, OUT]],
      [
        set({ account: { ...ada, status: "expired" } }),
        [
          "Notes on this phone ✓",
          "Your sign-in as ada@example.com has ended. Changes are kept on this phone until you sign in again.",
          "Sign in again, Sign out",
        ],
      ],
    ],
  }),
  writtenScript("workspaces", "offline", "workspaces that cannot be listed, and can again", {
    context: phone,
    names,
    server: both,
    seed: [],
    before: [offline],
    start: [
      "Notes on this phone ✓",
      "# Lydie Cloud",
      "(Your workspaces could not be listed. Check your connection.)",
      "<Try again>",
      ADA,
      OUT,
    ],
    steps: [
      [hold],
      [
        workspaces({ type: "retry" }),
        ["Notes on this phone ✓", "# Lydie Cloud", "(loading)", ADA, OUT],
      ],
      [release, ["Notes on this phone ✓", "# Lydie Cloud", "Acme", "Home", ADA, OUT]],
    ],
  }),
  writtenScript("workspaces", "sign-out", "signing out asks before it deletes what was not sent", {
    context: hosted,
    names,
    server: { ...both, answers: ["unsent", "unsent", "ok"] },
    seed: [],
    start: inAcme("Synced"),
    steps: [
      [
        workspaces({ type: "signOut" }),
        undefined,
        [
          "confirm Some changes have not been sent Delete and sign out destructive: They are only on this phone. Signing out now deletes them.",
        ],
      ],
      [workspaces({ type: "answer", ask: "1", yes: false })],
      [offline],
      [workspaces({ type: "signOut" }), undefined, ["toast error Could not sign out: Offline"]],
      [release],
      [
        workspaces({ type: "signOut" }),
        undefined,
        [
          "confirm Some changes have not been sent Delete and sign out destructive: They are only on this phone. Signing out now deletes them.",
        ],
      ],
      [hold],
      [
        workspaces({ type: "answer", ask: "2", yes: true }),
        [...inAcme("Synced").slice(0, -1), "Sign out …, Delete account…"],
      ],
      [release, ["Notes on this phone ✓", "Sign in to Lydie Cloud"]],
    ],
  }),
  writtenScript(
    "workspaces",
    "trouble",
    "changes refused, texts nobody else has, and a version too old",
    {
      context: {
        ...hosted,
        sync: { ...synced, rejected: 2 },
        refused: ["You can no longer edit this page", "You can no longer edit this page"],
        kept: [{ documentId: "d1", text: "What I wrote" }],
      },
      names,
      server: both,
      seed: [],
      start: inAcme(
        "2 changes could not be saved",
        "✗ You can no longer edit this page",
        "<Dismiss>",
        "= From a page that is gone, not sent: “What I wrote”",
      ),
      steps: [
        [workspaces({ type: "shareText", text: "d1" }), undefined, ["share What I wrote"]],
        [
          workspaces({ type: "dismissRefused" }),
          inAcme("Synced", "= From a page that is gone, not sent: “What I wrote”"),
        ],
        [
          workspaces({ type: "deleteText", text: "d1" }),
          undefined,
          ["confirm Delete this text? Delete destructive: It is only on this phone."],
        ],
        [workspaces({ type: "answer", ask: "1", yes: true }), inAcme("Synced")],
        [set({ outdated: true }), inAcme(UPDATE)],
        [workspaces({ type: "update" }), undefined, ["openStore"]],
      ],
    },
  ),
];

// ---

export function readSignIn(state: SignInState): string[] {
  const { step, email, providers, note, pending, other, error, update } = state;
  return [
    `${step}${email ? ` for ${email}` : ""}${pending ? `, ${pending} …` : ""}`,
    ...(update ? [`! ${update.button}`] : []),
    ...(providers.length > 0 ? [providers.join(", ")] : []),
    ...(note ? [`(${note})`] : []),
    ...(other ? [`<${other}>`] : []),
    ...(error ? [`✗ ${error}`] : []),
  ];
}

const signIn = (action: SignInAction): Step => ({ do: "dispatch", action });
const nobody = { me: null, email: "", outdated: false };
const WRONG = "That email and password do not match.";
const CODE = "That code is not right. Check the app and try again.";
const refused = (message: string) => ({ fails: { kind: "refused", message } });
const form = signIn({ type: "signIn", email: " ada@example.com ", password: "correct horse" });
const APP = ["(Enter the code from your authenticator app.)", "<Use a backup code>"];

export const signInScripts: WrittenScript[] = [
  writtenScript("signIn", "password", "a wrong password, a code, a backup code, and in", {
    context: nobody,
    names,
    server: {
      answers: [refused(WRONG), { fails: { kind: "code-required" } }, refused(CODE), "ok"],
    },
    seed: [],
    start: ["password", "apple, google"],
    steps: [
      [signIn({ type: "signIn", email: " ", password: "x" })],
      [form, ["password", "apple, google", `✗ ${WRONG}`], ["clearCode"]],
      [hold],
      [form, ["password, form …", "apple, google"]],
      // One at a time.
      [signIn({ type: "useProvider", provider: "google" })],
      [release, ["code", ...APP], ["clearCode"]],
      [signIn({ type: "verify", code: "000000" }), ["code", ...APP, `✗ ${CODE}`], ["clearCode"]],
      [
        signIn({ type: "useOther" }),
        ["backupCode", "(Enter one of your backup codes.)", "<Use the authenticator app>"],
        ["clearCode"],
      ],
      [signIn({ type: "verify", code: "abcd-efgh" }), undefined, ["signedIn"]],
    ],
  }),
  writtenScript("signIn", "providers", "Apple's or Google's sign-in, closed, refused and done", {
    context: { ...nobody, email: "ada@example.com" },
    names,
    server: {
      answers: [
        "cancelled",
        {
          fails: {
            kind: "no-apple",
            message: "Signing in with Apple is not available on this server. Sign in another way.",
          },
        },
        "ok",
      ],
    },
    seed: [],
    start: ["password for ada@example.com", "apple, google"],
    steps: [
      [signIn({ type: "useProvider", provider: "google" })],
      [
        signIn({ type: "useProvider", provider: "apple" }),
        [
          "password for ada@example.com",
          "google",
          "✗ Signing in with Apple is not available on this server. Sign in another way.",
        ],
        ["clearCode"],
      ],
      [
        signIn({ type: "useProvider", provider: "google" }),
        ["password for ada@example.com", "google"],
        ["signedIn"],
      ],
    ],
  }),
  writtenScript("signIn", "start-over", "a code that came too late, and a version too old", {
    context: nobody,
    names,
    server: {
      answers: [
        { fails: { kind: "code-required" } },
        { fails: { kind: "start-over", message: "The sign-in took too long. Sign in again." } },
      ],
    },
    seed: [],
    start: ["password", "apple, google"],
    steps: [
      [form, ["code", ...APP], ["clearCode"]],
      [
        signIn({ type: "verify", code: "123456" }),
        ["password", "apple, google", "✗ The sign-in took too long. Sign in again."],
        ["clearCode"],
      ],
      [
        set({ outdated: true }),
        ["password", UPDATE, "apple, google", "✗ The sign-in took too long. Sign in again."],
      ],
      [signIn({ type: "update" }), undefined, ["openStore"]],
    ],
  }),
];

// ---

export function readDeleteAccount(state: DeleteAccountState): string[] {
  const { notes, phase, message, retry, update, password, code, provider, button } = state;
  return [
    notes.length > 0 ? `Delete account: ${notes[0]!.split(" is deleted")[0]}` : "(gone)",
    ...(phase === "ready" ? [] : [`(${phase})`]),
    ...(update ? [`! ${update.button}`] : []),
    ...(password ? ["[Password]"] : []),
    ...(code ? [`[${code}]`] : []),
    ...(message ? [`(${message})`] : []),
    ...(retry ? [`<${retry}>`] : []),
    ...(phase === "ready"
      ? [`${button}${provider ? ` (${provider})` : ""}${state.pending ? " …" : ""}`]
      : []),
    ...(state.error ? [`✗ ${state.error}`] : []),
  ];
}

const remove = (action: DeleteAccountAction): Step => ({ do: "dispatch", action });
const withCode = { account: { email: "ada@example.com", twoFactor: true }, outdated: false };
const TITLE = "Delete account: ada@example.com";
const FIELDS = ["[Password]", "[Code from your authenticator app, or a backup code]"];
const SURE = "confirm Delete your account? Delete account destructive: This cannot be undone.";
const enough = remove({ type: "deleteAccount", password: "correct horse", code: "123456" });

export const deleteAccountScripts: WrittenScript[] = [
  writtenScript("deleteAccount", "password", "asked twice, refused once, and gone", {
    context: withCode,
    names,
    server: { confirmation: "password", answers: [{ fails: "That password is not right." }, "ok"] },
    seed: [],
    start: [TITLE, ...FIELDS, "Delete account"],
    steps: [
      // Not without both.
      [remove({ type: "deleteAccount", password: "correct horse" })],
      [enough, undefined, [SURE]],
      [remove({ type: "answer", ask: "1", yes: false })],
      [enough, undefined, [SURE]],
      [
        remove({ type: "answer", ask: "2", yes: true }),
        [TITLE, ...FIELDS, "Delete account", "✗ That password is not right."],
      ],
      [enough, undefined, [SURE]],
      [
        remove({ type: "answer", ask: "3", yes: true }),
        ["(gone)", "[Password]", "Delete account"],
        [
          "goHome",
          "deleted Your account was deleted: Everything from Lydie Cloud is gone from this phone. The notes on this phone are still here.",
        ],
      ],
    ],
  }),
  writtenScript(
    "deleteAccount",
    "provider",
    "confirmed by signing in once more, which can be closed",
    {
      context: { account: { email: "ada@example.com", twoFactor: false }, outdated: false },
      names,
      server: { confirmation: "google", answers: ["cancelled"] },
      seed: [],
      start: [TITLE, "(Sign in once more to delete the account.)", "Continue with Google (google)"],
      steps: [
        [remove({ type: "deleteAccount" }), undefined, [SURE]],
        [remove({ type: "answer", ask: "1", yes: true })],
        [set({ outdated: true }), [TITLE, "(outdated)", UPDATE]],
        [remove({ type: "update" }), undefined, ["openStore"]],
      ],
    },
  ),
  writtenScript("deleteAccount", "offline", "nothing is deleted without a connection", {
    context: withCode,
    names,
    server: { confirmation: "password" },
    seed: [],
    before: [offline],
    start: [
      TITLE,
      "(offline)",
      "(Lydie could not be reached. Deleting your account needs a connection, so nothing was deleted.)",
      "<Try again>",
    ],
    steps: [
      [enough],
      [release],
      [remove({ type: "retry" }), [TITLE, ...FIELDS, "Delete account"]],
      // The sign-in ended meanwhile.
      [set({ account: null }), ["(gone)", "[Password]", "Delete account"], ["goHome"]],
    ],
  }),
];

// ---

export function readCaptures({ message, items, retry, busy }: CapturesState): string[] {
  return [
    ...items.flatMap(({ title, reason, redirect }) => [
      `${title}: ${reason}`,
      ...(redirect ? [`  <${redirect}>`] : []),
    ]),
    ...(message ? [`(${message.split(". ").at(-1)})`] : []),
    ...(retry ? [`<${retry}>${busy ? " …" : ""}`] : []),
  ];
}

const captures = (action: CapturesAction): Step => ({ do: "dispatch", action });
const recipe = { id: "i1", title: "Recipe", place: "Acme", reason: "Sign in to save it." };
const broken = { id: "i2", title: null, place: null, reason: "What was shared could not be read." };
const BROKEN = "Shared item: What was shared could not be read.";

export const capturesScripts: WrittenScript[] = [
  writtenScript("captures", "held", "tried again, saved here instead, and deleted", {
    context: { held: [recipe, broken] },
    names,
    seed: [],
    start: [
      "Recipe: For Acme. Sign in to save it.",
      "  <Save on this phone instead>",
      BROKEN,
      "<Try again>",
    ],
    steps: [
      [hold],
      [
        captures({ type: "retry" }),
        [
          "Recipe: For Acme. Sign in to save it.",
          "  <Save on this phone instead>",
          BROKEN,
          "<Try again> …",
        ],
      ],
      [
        release,
        [
          "Recipe: For Acme. Sign in to save it.",
          "  <Save on this phone instead>",
          BROKEN,
          "<Try again>",
        ],
      ],
      // It was to go nowhere else.
      [captures({ type: "redirectItem", item: "i2" })],
      [captures({ type: "redirectItem", item: "i1" }), [BROKEN, "<Try again>"]],
      [
        captures({ type: "deleteItem", item: "i2" }),
        undefined,
        [
          "confirm Delete “Shared item”? Delete destructive: It was not saved anywhere else in Lydie.",
        ],
      ],
      [offline],
      [
        captures({ type: "answer", ask: "1", yes: true }),
        undefined,
        ["toast error That did not work: Offline"],
      ],
      [release],
      [
        captures({ type: "deleteItem", item: "i2" }),
        undefined,
        [
          "confirm Delete “Shared item”? Delete destructive: It was not saved anywhere else in Lydie.",
        ],
      ],
      [captures({ type: "answer", ask: "2", yes: true }), ["(Nothing is waiting now.)"]],
    ],
  }),
  writtenScript("captures", "none", "nothing was shared", {
    context: { held: [] },
    names,
    seed: [],
    start: ["(Nothing is waiting now.)"],
    steps: [],
  }),
];
