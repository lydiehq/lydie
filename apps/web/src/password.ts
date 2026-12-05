// What the pages outside the app say about passwords (the account plugin says the same in
// Settings and the sign-in dialog).

// What the server accepts, as at sign-up.
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

// What every reset request answers, whether or not there is an account for the address.
export const RESET_SENT =
  "If there's an account for that address, we've sent a link to reset the password. It works for an hour.";

// Why a new password (typed twice) cannot be sent yet, or null.
export function newPasswordProblem(next: string, confirm: string): string | null {
  if (next.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (next.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (confirm && next !== confirm) return "The two passwords are not the same.";
  return null;
}

type Failure = { code?: string; kind?: string; message?: string } | null;

// A reset with the link's token that did not work: the link is spent (used, expired or
// mangled), or something to fix and try again.
export function resetFailure(error: unknown): { linkSpent: boolean; message: string } {
  const e = error as Failure;
  const code = (e?.code ?? "").toUpperCase();
  if (code === "INVALID_TOKEN" || code === "USER_NOT_FOUND") {
    return {
      linkSpent: true,
      message: "This link has expired or was already used. Ask for a new one below.",
    };
  }
  if (code === "PASSWORD_TOO_SHORT") {
    return { linkSpent: false, message: `Use at least ${PASSWORD_MIN} characters.` };
  }
  if (code === "PASSWORD_TOO_LONG") {
    return { linkSpent: false, message: `Use at most ${PASSWORD_MAX} characters.` };
  }
  if (code === "RATE_LIMITED") {
    return { linkSpent: false, message: "Too many attempts. Wait a minute and try again." };
  }
  if (e?.kind === "network") {
    return {
      linkSpent: false,
      message: "Lydie cannot reach the server. Check your connection and try again.",
    };
  }
  return { linkSpent: false, message: e?.message || "That did not work. Try again." };
}
