// The account's screens that every platform shares, over this window's account service.
import type { AppApi } from "@lydie/plugin-api";
import type { AccountApi, SignInFollowUp } from "@lydie/plugin-api/hosted";
import { askFirst, deleteAccountScreen, signInScreen, unhandled } from "@lydie/plugin-api/screens";
import type {
  DeleteAccountAction,
  DeleteAccountEffect,
  DeleteAccountState,
  ScreenDef,
  SignInAction,
  SignInEffect,
  SignInFailure,
  SignInState,
} from "@lydie/plugin-api/screens";

import { continueAfterSignIn } from "./after-sign-in.ts";
import {
  authMessage,
  deleteAccountMessage,
  errorMessage,
  providerMessage,
  TWO_FACTOR_REQUIRED,
  twoFactorMessage,
} from "./format.ts";

// What a sign-in is for: its follow-up, and the page to come back to.
export type SignInAim = { then: SignInFollowUp; at: string | null };

// Where the window goes, once somebody is signed in.
export async function goOn(
  app: AppApi,
  api: AccountApi,
  aim: SignInAim,
  how: "sign-in" | "sign-up",
): Promise<void> {
  // A hosted window opened without a session: now it can open what it was meant to.
  const { wanted } = api;
  if (wanted)
    await api.openScope(wanted).catch((error: unknown) =>
      app.notify({
        kind: "error",
        title: "Signed in, but the workspace did not open",
        description: errorMessage(error),
        action: { label: "Try again", onPress: () => void api.openScope(wanted) },
      }),
    );
  else await continueAfterSignIn(app, api, { ...aim, how });
}

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? "";

const GONE = /EXPIRED|TOO_MANY_ATTEMPTS|TWO_FACTOR_COOKIE/i;
const failed = (words: (error: unknown) => string) => (error: unknown) => {
  const failure: SignInFailure =
    codeOf(error) === TWO_FACTOR_REQUIRED
      ? { kind: "code-required" }
      : { kind: GONE.test(codeOf(error)) ? "start-over" : "refused", message: words(error) };
  throw failure;
};
const yes = () => true;

// This version of the app is the server's own, or says that it is too old by itself (SyncStatus).
const current = { getSnapshot: () => false, subscribe: () => () => {} };

// `open`: what the window does next.
export const signIn: ScreenDef<SignInAim, SignInState, SignInAction, SignInEffect, AppApi> = {
  open(aim, { app }) {
    const api = app.services!.account!;
    const state = api.state.get();
    return signInScreen({
      outdated: current,
      email: state.status === "expired" ? state.user.email : "",
      providers: ["google", "apple"],
      // The web app leaves the page here and finishes when it comes back.
      provider: (provider) =>
        api.signInWith(provider, aim).then(yes, (error: unknown) => {
          const message = providerMessage(error, provider);
          if (message === null) return false;
          if (provider === "apple" && codeOf(error) === "unavailable") {
            const failure: SignInFailure = { kind: "no-apple", message };
            throw failure;
          }
          return failed(() => message)(error);
        }),
      signIn: (input) =>
        api.signIn(input).then(
          yes,
          failed((error) => authMessage(error, "sign-in")),
        ),
      verify: ({ code, method }) =>
        api.verifySignIn({ code: code.trim(), method }).then(yes, failed(twoFactorMessage)),
      failure: (error) => error as SignInFailure,
    });
  },
  perform(effect, { app, open: aim, isClosed, pass }) {
    switch (effect.type) {
      case "signedIn": {
        // The dialog was closed meanwhile: the person went on with something else.
        if (isClosed()) return;
        // It closes first, so nothing after that may fail onto it.
        app.overlays.close("account.signIn");
        void goOn(app, app.services!.account!, aim, "sign-in");
        return;
      }
      case "clearCode":
        return pass(effect);
      case "openStore":
        return;
      default:
        return unhandled(effect);
    }
  },
};

export const deleteAccount: ScreenDef<
  null,
  DeleteAccountState,
  DeleteAccountAction,
  DeleteAccountEffect
> = {
  open(_, { app }) {
    const api = app.services!.account!;
    let context: ReturnType<typeof read> | null = null;
    const read = () => {
      const state = api.state.get();
      return {
        account:
          state.status === "signed-in"
            ? { email: state.user.email, twoFactor: state.user.twoFactorEnabled === true }
            : null,
        outdated: false,
      };
    };
    return deleteAccountScreen({
      device: "device",
      context: {
        getSnapshot: () => (context ??= read()),
        subscribe: (listener) =>
          api.state.subscribe(() => {
            context = null;
            listener();
          }),
      },
      // Without a password the server takes a sign-in of the last minutes.
      confirmation: async () =>
        (await api.twoFactor?.hasPassword()) === false ? null : "password",
      async deleteAccount({ password, code }) {
        await api.deleteAccount!({
          ...(password === null ? {} : { password }),
          ...(code === null ? {} : { code: code.replace(/\s+/g, "") }),
        });
        return true;
      },
      failure: deleteAccountMessage,
    });
  },
  perform(effect, { app, dispatch }) {
    switch (effect.type) {
      case "confirm":
        return askFirst(app, effect, dispatch);
      case "deleted":
        return app.notify({
          kind: "success",
          title: effect.message,
          description: effect.detail,
          duration: Number.POSITIVE_INFINITY,
        });
      // The settings page of an account goes with it.
      case "goHome":
        return;
      case "openStore":
        return;
      default:
        return unhandled(effect);
    }
  },
};
