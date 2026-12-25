// The account on this phone, free of React Native: what `createSession` needs from it, and signing
// in with Google. session-native.ts gives it the keychain, the network and the system's browser.
import { LYDIE_VERSION } from "@lydie/contract";
import {
  acceptProviderReturn,
  beginProviderSignIn,
  createSession,
  isApiError,
  TWO_FACTOR_REQUIRED,
} from "@lydie/sync";
import type {
  FetchLike,
  PendingSignInStorage,
  SecretStorage,
  Session,
  SessionUser,
} from "@lydie/sync";

// The hosted API this build talks to. There is no default: without the setting there is no
// account, and nothing leaves the phone. Without TLS only on a local network, and only in a
// development build or one that runs the probe.
export function cloudUrl(
  setting: string | undefined,
  allowLocal: boolean = isDevelopment(),
): string | null {
  try {
    const url = new URL(setting?.trim() ?? "");
    const address = url.toString().replace(/\/+$/, "");
    if (url.protocol === "https:") return address;
    return allowLocal && url.protocol === "http:" && isLocalAddress(address) ? address : null;
  } catch {
    return null;
  }
}

function isDevelopment(): boolean {
  const { __DEV__: dev } = globalThis as { __DEV__?: boolean };
  return dev === true || process.env.EXPO_PUBLIC_CLOUD_PROBE === "1";
}

// This computer, or an address only a local network has.
export function isLocalAddress(address: string): boolean {
  let host: string;
  try {
    host = new URL(address).hostname;
  } catch {
    return false;
  }
  if (host === "localhost" || host === "[::1]") return true;
  const parts = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!parts) return false;
  const [first, second] = [Number(parts[1]), Number(parts[2])];
  return (
    first === 127 ||
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)
  );
}

// What expo-secure-store offers.
export type NativeSecrets = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

// SecureStore takes only letters, digits, ".", "-" and "_" in a key; the session's has an address.
const encodeKey = (key: string) =>
  key.replace(/[^A-Za-z0-9.-]/g, (char) => `_${char.charCodeAt(0).toString(16)}_`);

// A drawn profile picture is an SVG of several KB inside the session, and the system's store is
// for values of about 2 KB. The picture comes back with the next session check.
function withoutDrawnPicture(value: string): string {
  try {
    const stored = JSON.parse(value) as { user?: { image?: unknown } } | null;
    const image = stored?.user?.image;
    if (typeof image !== "string" || !image.startsWith("data:")) return value;
    return JSON.stringify({ ...stored, user: { ...stored!.user, image: null } });
  } catch {
    return value;
  }
}

export function createSecrets(native: NativeSecrets): SecretStorage {
  return {
    get: (key) => native.getItemAsync(encodeKey(key)),
    set: (key, value) => native.setItemAsync(encodeKey(key), withoutDrawnPicture(value)),
    delete: (key) => native.deleteItemAsync(encodeKey(key)),
  };
}

// The Origin Lydie's native apps name themselves with, whatever the build's own scheme is.
const APP_ORIGIN = "lydie://";

// The system would keep the sign-in's cookie and send it along, and the server then judges the
// request as a browser's. This app holds a bearer token only.
export function asMobileApp(send: FetchLike, system: string): FetchLike {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", APP_ORIGIN);
    headers.set("user-agent", `Lydie-Mobile (${system})`);
    // The API redirects no request that carries the token, and one that is sent on would take the
    // token along.
    const redirect = headers.has("authorization") ? { redirect: "error" as const } : {};
    return send(input, { ...init, ...redirect, headers, credentials: "omit" });
  };
}

export function createMobileSession(options: {
  baseUrl: string;
  secrets: SecretStorage;
  fetch: FetchLike;
  // The app's version, e.g. "0.1.0".
  version: string;
  // "iPhone", "iPad" or "Android": how the list of signed-in devices names this one.
  system: string;
}): Session {
  return createSession({
    baseUrl: options.baseUrl,
    secrets: options.secrets,
    fetch: asMobileApp(options.fetch, options.system),
    version: LYDIE_VERSION,
    client: `mobile/${options.version}`,
    revokeLater: true,
  });
}

// The keychain outlives the app: installed again, it would find the account of the installation
// before. `marker` is a file of this installation.
export async function forgetEarlierInstall(options: {
  baseUrl: string;
  secrets: SecretStorage;
  marker: { exists(): boolean; create(): void };
}): Promise<void> {
  const { baseUrl, secrets, marker } = options;
  if (marker.exists()) return;
  for (const key of [`lydie.session:${baseUrl}`, "lydie.scope"]) await secrets.delete(key);
  marker.create();
}

// ASWebAuthenticationSession catches this scheme for the app that started it, registered or not, so
// the development build, whose own scheme the server refuses, signs in with it too.
export const SIGN_IN_RETURN = "lydie://auth/callback";

const isSignInReturn = (url: URL) =>
  `${url.protocol}//${url.host}${url.pathname}` === SIGN_IN_RETURN;

// Whether a link that opened the app is a sign-in's return. One that arrives as a link was not
// asked for here (`signInWithGoogle` gets its own from the browser session), so it opens nothing.
export function isSignInLink(link: string): boolean {
  try {
    return isSignInReturn(new URL(link));
  } catch {
    return false;
  }
}

// expo-web-browser's `openAuthSessionAsync`.
export type OpenAuthSession = (
  url: string,
  returnTo: string,
) => Promise<{ type: string; url?: string | null }>;

export class ProviderSignInError extends Error {
  override readonly name = "ProviderSignInError";
  constructor(readonly code: string) {
    super(`Signing in with Google did not work (${code})`);
  }
}

// Null when the person closed the browser. The nonce lives in this call alone: a return counts
// once, for the attempt that waits for it, and none outlives the app.
export async function signInWithGoogle(
  session: Pick<Session, "socialUrl" | "signInWithToken" | "state">,
  openAuthSession: OpenAuthSession,
  now: () => number = Date.now,
): Promise<SessionUser | null> {
  const pending = memoryStorage();
  const returnTo = beginProviderSignIn(pending, SIGN_IN_RETURN, now());
  const result = await openAuthSession(session.socialUrl("google", returnTo), SIGN_IN_RETURN);
  if (result.type !== "success" || !result.url) return null;
  const url = new URL(result.url);
  if (!isSignInReturn(url)) throw new ProviderSignInError("unexpected_return");
  const accepted = acceptProviderReturn(url, pending, {
    signedIn: session.state.get().status === "signed-in",
    now: now(),
  });
  if (!accepted) throw new ProviderSignInError("no_token");
  if ("ignored" in accepted) throw new ProviderSignInError(accepted.ignored);
  if ("error" in accepted) {
    if (accepted.error === "access_denied") return null;
    throw new ProviderSignInError(accepted.error);
  }
  return session.signInWithToken(accepted.token);
}

function memoryStorage(): PendingSignInStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

export type SignInFailure =
  // The password was right and the account asks for a code too.
  | { kind: "code-required" }
  // The pending code step is gone: the password again.
  | { kind: "start-over"; message: string }
  | { kind: "refused"; message: string };

const REFUSALS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password do not match.",
  INVALID_EMAIL: "That is not an email address.",
  INVALID_CODE: "That code is not right. Check the app and try again.",
  INVALID_BACKUP_CODE: "That backup code is not right, or was used already.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes and try again.",
};

export function signInFailure(error: unknown): SignInFailure {
  if (error instanceof ProviderSignInError) {
    return {
      kind: "refused",
      message:
        error.code === "unavailable"
          ? "Signing in with Google is not available on this server."
          : "Signing in with Google did not work. Try again.",
    };
  }
  if (isApiError(error)) {
    if (error.code === TWO_FACTOR_REQUIRED) return { kind: "code-required" };
    if (/expired|too_many_attempts|two_factor_cookie/i.test(error.code)) {
      return { kind: "start-over", message: "The sign-in took too long. Sign in again." };
    }
    if (error.kind === "network") {
      return { kind: "refused", message: "Lydie could not be reached. Check your connection." };
    }
    if (error.status === 429) {
      return { kind: "refused", message: "Too many attempts. Wait a minute and try again." };
    }
    if (error.outdated) {
      return { kind: "refused", message: "This version of Lydie is too old. Update the app." };
    }
    const known = REFUSALS[error.code];
    if (known) return { kind: "refused", message: known };
  }
  return { kind: "refused", message: "Signing in did not work. Try again." };
}
