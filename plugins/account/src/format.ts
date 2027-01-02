import { cutText } from "@lydie/plugin-api";
import type { RejectedChange } from "@lydie/plugin-api";
import type { AuthProvider, HostedApiError } from "@lydie/plugin-api/hosted";

// What a piece of work failed with, or null when it did not. Instead of `try` in components: the
// React Compiler skips a component whose `try` has a `finally`, a `throw` or a condition in it.
export function failureOf(work: Promise<unknown>): Promise<{ error: unknown } | null> {
  return work.then(
    () => null,
    (error: unknown) => ({ error }),
  );
}

export function errorMessage(error: unknown): string {
  const e = error as HostedApiError | null;
  if (e?.kind === "network")
    return "Lydie cannot reach the server. Check your connection and try again.";
  if (e?.code === "rate_limited") return "Too many attempts. Wait a minute and try again.";
  return e instanceof Error ? e.message : String(error);
}

// Better Auth's messages for the common sign-in failures, in plain words.
export function authMessage(error: unknown, mode: "sign-in" | "sign-up"): string {
  const e = error as HostedApiError | null;
  const code = (e?.code ?? "").toUpperCase();
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "That email and password do not match.";
  if (code === "USER_ALREADY_EXISTS" || code.includes("ALREADY_EXISTS")) {
    return "There is already an account with this email. Sign in instead.";
  }
  if (code === "PASSWORD_TOO_SHORT") return "Use at least 8 characters for the password.";
  if (mode === "sign-in" && e?.status === 401) return "That email and password do not match.";
  return errorMessage(error);
}

// What the server accepts for a password, as at sign-up.
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

// Why a new password (typed twice) cannot be sent yet, or null.
export function newPasswordProblem(next: string, confirm: string): string | null {
  if (next.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (next.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (confirm && next !== confirm) return "The two passwords are not the same.";
  return null;
}

// What every reset request answers, whether or not there is an account for the address.
export const RESET_SENT =
  "If there's an account for that address, we've sent a link to reset the password. It works for an hour.";

// Changing the password, in plain words.
export function passwordMessage(error: unknown): string {
  const e = error as HostedApiError | null;
  const code = (e?.code ?? "").toUpperCase();
  if (code === "INVALID_PASSWORD") return "That current password is not right.";
  if (code === "PASSWORD_TOO_SHORT") return `Use at least ${PASSWORD_MIN} characters.`;
  if (code === "PASSWORD_TOO_LONG") return `Use at most ${PASSWORD_MAX} characters.`;
  if (code === "CREDENTIAL_ACCOUNT_NOT_FOUND") return "This account has no password to change.";
  return errorMessage(error);
}

// The error code of a password sign-in that also needs a code (AccountApi.signIn).
export const TWO_FACTOR_REQUIRED = "two_factor_required";

const START_OVER = "The sign-in took too long. Sign in again.";

// Two-step verification failures (setting it up, or the code step of a sign-in), in plain words.
export function twoFactorMessage(error: unknown): string {
  const e = error as HostedApiError | null;
  const code = (e?.code ?? "").toUpperCase();
  if (code === "INVALID_PASSWORD") return "That password is not right.";
  if (code === "INVALID_CODE") return "That code is not right. Check the app and try again.";
  if (code === "INVALID_BACKUP_CODE") return "That backup code is not right, or was used already.";
  if (code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" || code === "TWO_FACTOR_EXPIRED") {
    return START_OVER;
  }
  if (code === "INVALID_TWO_FACTOR_COOKIE") return START_OVER;
  if (code === "ACCOUNT_TEMPORARILY_LOCKED") {
    return "Too many wrong codes. Wait 15 minutes and try again.";
  }
  return errorMessage(error);
}

// A provider sign-in that did not complete (`provider`), in plain words; null when the
// user cancelled it. A window it came back to does not know the provider: null.
export function providerMessage(
  errorOrCode: unknown,
  provider: AuthProvider | null = null,
): string | null {
  const code = (
    typeof errorOrCode === "string"
      ? errorOrCode
      : ((errorOrCode as HostedApiError | null)?.code ?? "")
  ).toLowerCase();
  const name = provider && PROVIDER_NAMES[provider];
  if (code === "cancelled" || code === "superseded") return null;
  if (code === "unable_to_create_user") {
    return `Lydie could not create an account for ${name ? `this ${name} account` : "that account"}. Try again later.`;
  }
  if (code === "access_denied") return `${name ? `${name} sign-in` : "The sign-in"} was cancelled.`;
  if (code.includes("account_not_linked")) {
    return "There is already a Lydie account with this email. Sign in the way you did before.";
  }
  if (code === "timeout") return "The sign-in in your browser took too long. Try again.";
  if (code === "unavailable") {
    const message = (errorOrCode as Error | null)?.message;
    return typeof errorOrCode !== "string" && message
      ? message
      : `Signing in ${name ? `with ${name}` : "this way"} is not available right now.`;
  }
  return `Signing in ${name ? `with ${name} ` : ""}did not work. Try again.`;
}

export const PROVIDER_NAMES: Readonly<Record<AuthProvider, string>> = {
  google: "Google",
  apple: "Apple",
};

// The providers among an account's sign-in methods, by name: "Google", "Google and Apple".
export function providerNames(methods: readonly string[]): string | null {
  const names = (["google", "apple"] as const)
    .filter((provider) => methods.includes(provider))
    .map((provider) => PROVIDER_NAMES[provider]);
  return names.length > 0 ? names.join(" and ") : null;
}

const ATTEMPTS: Record<string, (page: string) => string> = {
  "doc.create": (page) => `create ${page}`,
  "doc.rename": (page) => `rename ${page}`,
  "doc.move": (page) => `move ${page}`,
  "doc.delete": (page) => `delete ${page}`,
  "doc.restore": (page) => `restore ${page}`,
  "doc.purge": (page) => `delete ${page} permanently`,
  "doc.updateBody": (page) => `save ${page}`,
  "doc.setProperties": (page) => `change the properties of ${page}`,
};

function pageOf({ pageTitle }: RejectedChange): string {
  if (pageTitle === undefined) return "a page";
  if (pageTitle === null) return "a page that no longer exists";
  const title = pageTitle.trim() || "Untitled";
  return `“${title.length > 60 ? `${cutText(title, 59)}…` : title}”`;
}

// "Could not rename “Plan”: you no longer have access".
export function describeRejected(change: RejectedChange): string {
  // A file's says it all, with the file's name.
  if (change.operation === "attachment.upload") return change.reason.message;
  const attempt =
    ATTEMPTS[change.operation]?.(pageOf(change)) ??
    (change.pageTitle ? `save a change to ${pageOf(change)}` : "save a change");
  const reason =
    change.reason.code === "forbidden" ? "you no longer have access" : change.reason.message;
  return `Could not ${attempt}: ${reason}`;
}

// Deleting the account, in plain words. The server names the workspaces in a conflict.
export function deleteAccountMessage(error: unknown): string {
  const e = error as HostedApiError | null;
  switch (e?.code) {
    case "password_required":
      return "Enter your password.";
    case "invalid_password":
      return "That password is not right.";
    case "code_required":
      return "Enter a code from your authenticator app, or a backup code.";
    case "invalid_code":
      return "That code is not right.";
    case "reauthenticate":
      return "For your safety, sign out and sign in again, then delete your account within 10 minutes.";
    case "conflict":
      return `${e.message}. Transfer ownership to another member, or delete the workspace, first.`;
    default:
      return errorMessage(error);
  }
}
