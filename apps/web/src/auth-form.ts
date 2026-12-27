// The inline sign-in of the pages outside the app (`standalone.tsx`) and of the desktop start
// screen: which step it is on and what it waits for. The fields' text stays in the components.
export type AuthMode = "sign-in" | "sign-up";

export type AuthState =
  | {
      step: "credentials";
      mode: AuthMode;
      // A password sign-in (or sign-up) on its way, or a provider sign-in in the browser.
      pending: "password" | "provider" | null;
      error: string | null;
    }
  // The password was right and the account asks for a code too.
  | { step: "second-factor"; method: "app" | "backup"; pending: boolean; error: string | null }
  | { step: "forgot" };

export type AuthEvent =
  | { type: "mode"; mode: AuthMode }
  | { type: "forgot" }
  | { type: "back" }
  | { type: "submit" }
  | { type: "provider" }
  | { type: "two-factor" }
  | { type: "method" }
  | { type: "done" }
  | { type: "failed"; error: string | null; mode?: AuthMode }
  // The pending two-step sign-in is gone: start again from the password.
  | { type: "expired"; error: string };

export const initialAuth = (mode: AuthMode = "sign-in"): AuthState & { step: "credentials" } => ({
  step: "credentials",
  mode,
  pending: null,
  error: null,
});

// Nothing changes step while something is on its way; a step's error goes with it.
export function authReducer(state: AuthState, event: AuthEvent): AuthState {
  switch (state.step) {
    case "forgot":
      return event.type === "back" ? initialAuth("sign-in") : state;
    case "credentials":
      if (state.pending === null) {
        if (event.type === "mode") return initialAuth(event.mode);
        if (event.type === "forgot" && state.mode === "sign-in") return { step: "forgot" };
        if (event.type === "submit") return { ...state, pending: "password", error: null };
        if (event.type === "provider") return { ...state, pending: "provider", error: null };
        return state;
      }
      if (event.type === "two-factor" && state.pending === "password") {
        return { step: "second-factor", method: "app", pending: false, error: null };
      }
      if (event.type === "done") return { ...state, pending: null };
      if (event.type === "failed") {
        return { ...state, mode: event.mode ?? state.mode, pending: null, error: event.error };
      }
      return state;
    case "second-factor":
      if (!state.pending) {
        if (event.type === "submit") return { ...state, pending: true, error: null };
        if (event.type === "method") {
          return {
            step: "second-factor",
            method: state.method === "app" ? "backup" : "app",
            pending: false,
            error: null,
          };
        }
        return state;
      }
      if (event.type === "done") return { ...state, pending: false };
      if (event.type === "failed") return { ...state, pending: false, error: event.error };
      if (event.type === "expired") return { ...initialAuth("sign-in"), error: event.error };
      return state;
  }
}

const CODE_ERRORS: Record<string, string> = {
  INVALID_CODE: "That code is not right. Check the app and try again.",
  INVALID_BACKUP_CODE: "That backup code is not right, or was used already.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes and try again.",
};

// What a refused code means for the form.
export function secondFactorFailure(error: {
  code?: string;
  message: string;
}): AuthEvent & { type: "failed" | "expired" } {
  const failure = (error.code ?? "").toUpperCase();
  if (/EXPIRED|TOO_MANY_ATTEMPTS|TWO_FACTOR_COOKIE/.test(failure)) {
    return { type: "expired", error: "This sign-in has expired. Sign in again." };
  }
  return { type: "failed", error: CODE_ERRORS[failure] ?? error.message };
}
