// The account: which notes are open on a phone, signing in, and deleting the account (the web only). What is secret (a
// password, a code) goes to the core in one action and is never in a State; tokens never leave the core's
// host. What a provider's sign-in shows, its browser or system sheet, is the platform's.
import { z } from "zod";

import { act, answer, confirm, maybe, named, toast } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const AccountUpdate = named(
  "AccountUpdate",
  z.object({ text: z.string(), button: z.string() }),
);
const update = maybe(AccountUpdate).describe(
  "The server refuses this version as too old. The button is the action `update`.",
);

export const WorkspacesState = named(
  "WorkspacesState",
  z.object({
    workspaces: z.array(
      named(
        "WorkspacesEntry",
        z.object({
          id: maybe(z.string()).describe("Null: the notes on this phone, which stand first."),
          name: z.string(),
          detail: maybe(z.string()),
          selected: z.boolean(),
        }),
      ),
    ),
    heading: maybe(z.string()).describe("Over those that are not on this phone alone."),
    loading: z.boolean().describe("The account's workspaces are asked for."),
    message: maybe(z.string()).describe("Why they are not listed."),
    retry: maybe(z.string()).describe("What the button says that asks again."),
    update,
    sync: maybe(z.string()).describe("How sending and receiving stands."),
    refused: maybe(
      named("WorkspacesRefused", z.object({ reasons: z.array(z.string()), button: z.string() })),
    ).describe("Changes the server did not take."),
    kept: z
      .array(named("WorkspacesKept", z.object({ id: z.string(), text: z.string() })))
      .describe(
        "Texts of pages that are gone, which nobody else has: the start of each, in words.",
      ),
    account: maybe(z.string()).describe("Who is signed in, or was."),
    signIn: maybe(z.string()).describe("What the button says that signs in, or in again."),
    canSignOut: z.boolean(),
    signingOut: z.boolean(),
    diagnostics: z
      .array(z.string())
      .describe(
        "What went wrong with sync lately, the newest first, to copy for someone who helps: when, what kind, the server's code.",
      ),
    sharing: z.string().describe("How something comes here from another app."),
    waiting: maybe(z.string()).describe(
      "What the button says that shows what came and is not saved: the action `openCaptures`.",
    ),
    deleteAccount: maybe(z.string()).describe(
      "What the last button says, which opens the page where the account is deleted. Only for who is signed in.",
    ),
  }),
);
export type WorkspacesState = z.output<typeof WorkspacesState>;

export const WorkspacesAction = named(
  "WorkspacesAction",
  z.discriminatedUnion("type", [
    act("pickWorkspace", { workspace: maybe(z.string()) }),
    act("retry", {}),
    act("update", {}),
    act("dismissRefused", {}),
    act("shareText", { text: z.string().describe("Of `kept`, its id.") }),
    act("deleteText", { text: z.string() }),
    act("signIn", {}),
    act("signOut", {}),
    act("openCaptures", {}),
    act("deleteAccount", {}),
    answer,
  ]),
);
export type WorkspacesAction = z.input<typeof WorkspacesAction>;

export const WorkspacesEffect = named(
  "WorkspacesEffect",
  z.discriminatedUnion("type", [
    act("goHome", {}).describe("Every screen over Home closes."),
    act("signIn", {}),
    act("openCaptures", {}),
    act("openStore", {}),
    act("share", { text: z.string() }),
    act("openLink", { url: z.string(), failed: z.string() }).describe(
      "In the system's browser; `failed` is said when nothing opens it.",
    ),
    confirm,
    toast,
  ]),
);
export type WorkspacesEffect = z.output<typeof WorkspacesEffect>;

export const workspacesContract = {
  name: "workspaces",
  version: 3,
  state: WorkspacesState,
  action: WorkspacesAction,
  effect: WorkspacesEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

const Provider = named("AccountProvider", z.enum(["apple", "google"]));
export type AccountProvider = z.output<typeof Provider>;

export const SignInState = named(
  "SignInState",
  z.object({
    step: named("SignInStep", z.enum(["password", "code", "backupCode"])),
    email: z.string().describe("What its field starts with: the account that was signed in."),
    providers: z.array(Provider).describe("Each a button, over the fields."),
    note: maybe(z.string()).describe("Over the field of a code."),
    pending: maybe(named("SignInPending", z.enum(["apple", "google", "form"]))),
    other: maybe(z.string()).describe("What the button says that takes the other kind of code."),
    error: maybe(z.string()),
    update,
  }),
);
export type SignInState = z.output<typeof SignInState>;

export const SignInAction = named(
  "SignInAction",
  z.discriminatedUnion("type", [
    act("useProvider", { provider: Provider }),
    act("signIn", { email: z.string(), password: z.string() }),
    act("verify", { code: z.string() }),
    act("useOther", {}),
    act("update", {}),
  ]),
);
export type SignInAction = z.input<typeof SignInAction>;

export const SignInEffect = named(
  "SignInEffect",
  z.discriminatedUnion("type", [
    act("signedIn", {}).describe("Back to the workspaces."),
    act("clearCode", {}).describe("The code that was typed is of no more use."),
    act("openStore", {}),
  ]),
);
export type SignInEffect = z.output<typeof SignInEffect>;

export const signInContract = {
  name: "signIn",
  version: 1,
  state: SignInState,
  action: SignInAction,
  effect: SignInEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

export const DeleteAccountState = named(
  "DeleteAccountState",
  z.object({
    notes: z.array(z.string()).describe("What goes, and what stays."),
    phase: named("DeleteAccountPhase", z.enum(["loading", "ready", "offline", "outdated"])),
    message: maybe(z.string()),
    retry: maybe(z.string()),
    update,
    password: z.boolean().describe("Whether the password is asked for."),
    code: maybe(z.string()).describe("What the field of the second step is called."),
    provider: maybe(Provider).describe("Whose sign-in confirms it: its button deletes."),
    button: z.string(),
    pending: z.boolean(),
    error: maybe(z.string()),
  }),
);
export type DeleteAccountState = z.output<typeof DeleteAccountState>;

export const DeleteAccountAction = named(
  "DeleteAccountAction",
  z.discriminatedUnion("type", [
    act("retry", {}),
    act("deleteAccount", { password: maybe(z.string()), code: maybe(z.string()) }),
    act("update", {}),
    answer,
  ]),
);
export type DeleteAccountAction = z.input<typeof DeleteAccountAction>;

export const DeleteAccountEffect = named(
  "DeleteAccountEffect",
  z.discriminatedUnion("type", [
    act("goHome", {}),
    act("deleted", { message: z.string(), detail: z.string() }).describe("To be read and closed."),
    act("openStore", {}),
    confirm,
  ]),
);
export type DeleteAccountEffect = z.output<typeof DeleteAccountEffect>;

export const deleteAccountContract = {
  name: "deleteAccount",
  version: 1,
  state: DeleteAccountState,
  action: DeleteAccountAction,
  effect: DeleteAccountEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
