// Signing in, and deleting the account: two dialogs.
import type {
  DeleteAccountAction,
  DeleteAccountEffect,
  DeleteAccountState,
  SignInAction,
  SignInEffect,
  SignInState,
} from "@lydie/contract/screens";

import type { Hand, Reading, Seen } from "./replay.ts";

const NAMES = { google: "Continue with Google", apple: "Continue with Apple" };

const dialogs = ({ page }: Hand) => ({
  password: page.getByRole("dialog", { name: "Sign in", exact: true }),
  code: page.getByRole("dialog", { name: "Two-step verification" }),
});

async function alerts(
  seen: Seen,
  dialog: ReturnType<typeof dialogs>["code"],
  error: string | null,
) {
  const said = await dialog.getByRole("alert").allInnerTexts();
  seen.same("the error", said, error ? [error] : []);
}

export const signIn: Reading<SignInState, SignInAction, SignInEffect> = {
  arrive: (hand) => hand.overlay("account.signIn"),
  reads: [],

  async perform(action, { state }, hand) {
    const { password, code } = dialogs(hand);
    const off = state.pending !== null;
    switch (action.type) {
      case "useProvider": {
        await hand.press(password.getByRole("button", { name: NAMES[action.provider] }), off);
        return;
      }
      case "signIn":
        await password.getByRole("textbox", { name: /^Email/ }).fill(action.email);
        await password.getByLabel(/^Password/).fill(action.password);
        await hand.press(password.getByRole("button", { name: "Sign in", exact: true }), off);
        return;
      case "verify":
        await code.getByRole("textbox").fill(action.code);
        await hand.press(code.getByRole("button", { name: "Verify" }), off);
        return;
      case "useOther":
        await hand.press(code.getByRole("button", { name: state.other! }));
        return;
      case "update":
        return "absent";
    }
  },

  async performed(effect, hand) {
    const { password, code } = dialogs(hand);
    if (effect.type === "signedIn") {
      hand.compared++;
      await password.or(code).waitFor({ state: "detached", timeout: 5000 });
      hand.isGone = true;
    }
    // Looked at with the State: a field for a code is empty then.
  },

  async differences(state, hand, seen) {
    const { password, code } = dialogs(hand);
    const isPassword = state.step === "password";
    seen.want((await password.count()) === (isPassword ? 1 : 0), `the password at ${state.step}`);
    seen.want((await code.count()) === (isPassword ? 0 : 1), `the code at ${state.step}`);
    if (seen.wrong.length > 0) return;
    if (isPassword) {
      for (const [provider, name] of Object.entries(NAMES)) {
        const button = password.getByRole("button", { name });
        const isOffered = (state.providers as string[]).includes(provider);
        seen.want((await button.count()) === (isOffered ? 1 : 0), `whether it is there: ${name}`);
        if (!isOffered || (await button.count()) === 0) continue;
        seen.want(
          (await button.isDisabled()) === (state.pending !== null),
          `whether it is off: ${name}`,
        );
      }
      if (state.email) {
        const email = password.getByRole("textbox", { name: /^Email/ });
        seen.same("the email", await email.inputValue(), state.email);
      }
      await alerts(seen, password, state.error);
      return;
    }
    const text = await code.innerText();
    seen.want(text.includes(state.note!), state.note!);
    seen.want((await code.getByRole("button", { name: state.other! }).count()) === 1, state.other!);
    // Every answer to a code clears it.
    seen.same("the code", await code.getByRole("textbox").inputValue(), "");
    await alerts(seen, code, state.error);
  },
};

// The words name where they are read.
const here = (text: string) => text.replaceAll("this phone", "this device");

export const deleteAccount: Reading<DeleteAccountState, DeleteAccountAction, DeleteAccountEffect> =
  {
    reads: [],
    async arrive(hand) {
      await hand.overlay("settings", { page: "account" });
      await hand.press(hand.page.getByRole("button", { name: "Delete account…" }));
    },

    async perform(action, { state }, hand) {
      const dialog = hand.page.getByRole("dialog", { name: "Delete account" });
      switch (action.type) {
        case "retry":
          await hand.press(dialog.getByRole("button", { name: state.retry! }));
          return;
        case "deleteAccount": {
          const button = dialog.getByRole("button", { name: "Delete account" });
          if (state.phase !== "ready") {
            hand.compared++;
            if ((await button.count()) > 0) hand.note("it can be deleted");
            return;
          }
          if (state.password) await dialog.getByLabel(/^Password/).fill(action.password ?? "");
          if (state.code) await dialog.getByLabel(state.code).fill(action.code ?? "");
          const lacks = (state.password && !action.password) || (state.code && !action.code);
          await hand.press(button, Boolean(lacks));
          return;
        }
        case "answer":
          await hand.answer(action.yes ?? false);
          return;
        case "update":
          return "absent";
      }
    },

    async performed(effect, hand) {
      if (effect.type === "confirm") await hand.showsQuestion(effect);
      if (effect.type === "deleted")
        await hand.showsToast({ message: effect.message, detail: here(effect.detail) });
    },

    async differences(state, { page }, seen) {
      const dialog = page.getByRole("dialog", { name: "Delete account" });
      const isThere = state.notes.length > 0;
      seen.want((await dialog.count()) === (isThere ? 1 : 0), "whether there is an account");
      if (!isThere || seen.wrong.length > 0) return;
      const text = (await dialog.innerText()).replace(/\s+/g, " ");
      for (const note of state.notes) seen.want(text.includes(here(note)), note);
      if (state.message) seen.want(text.includes(state.message), state.message);
      const count = (name: string) => dialog.getByRole("button", { name, exact: true }).count();
      seen.want((await count("Try again")) === (state.retry ? 1 : 0), "whether to try again");
      seen.want(
        (await count("Delete account")) === (state.phase === "ready" ? 1 : 0),
        `whether it can be deleted at ${state.phase}`,
      );
      const password = await dialog.getByLabel(/^Password/).count();
      seen.want(password === (state.password ? 1 : 0), "whether the password is asked for");
      const code = await dialog.getByLabel(/^Code from your authenticator app/).count();
      seen.want(code === (state.code ? 1 : 0), "whether a code is asked for");
      await alerts(seen, dialog, state.error);
    },
  };
