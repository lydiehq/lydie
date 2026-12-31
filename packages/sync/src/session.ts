import { sha256Hex } from "./attachments.ts";
import { ApiError, createApiClient, isApiError } from "./http.ts";
import type { ApiClient } from "./http.ts";
import { createObservable, jsonEqual } from "./types.ts";
import type { FetchLike, KeyValueStorage, Observable, SecretStorage } from "./types.ts";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  image: string | null;
  // Two-step verification: a password sign-in also asks for a code. Absent in sessions stored
  // before it existed (read as off until the server is next asked).
  twoFactorEnabled?: boolean;
  // A Lydie admin (the core's `users.admin`): sees features that are not out yet.
  admin?: boolean;
};

// What finishes a sign-in that asked for a second factor: a code from the authenticator app, or
// one of the backup codes.
export type SecondFactor = { code: string; method: "app" | "backup" };

// Sets up an authenticator app: the otpauth:// link it scans and new backup codes. Two-step
// verification is on once `twoFactor.confirm` gets a code from the app.
export type TwoFactorSetup = { uri: string; backupCodes: string[] };

// The error code of a password sign-in that needs a second factor (`verifySignIn` finishes it).
export const TWO_FACTOR_REQUIRED = "two_factor_required";

// The header carrying a pending two-factor sign-in (the core's modules/auth/two-factor.ts).
const TWO_FACTOR_HEADER = "lydie-two-factor";

// Identity providers the core can sign in with.
const PROVIDERS = ["google", "apple"] as const;
export type AuthProvider = (typeof PROVIDERS)[number];

// Apple's answer to a native sign-in. `nonce` is the raw one; Apple was given its SHA-256
// (`createNonce`). Apple tells the name and the address only the first time.
export type AppleIdentity = {
  identityToken: string;
  nonce: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  // For the core to keep what ends its access at Apple when the account is deleted.
  authorizationCode?: string | null;
};

// `sameUserAs`: signing in again to confirm something. Another account's session is ended at once
// and the sign-in rejects with an ApiError coded DIFFERENT_ACCOUNT; the current session stays.
export type SignInAgain = { sameUserAs?: string };

export const DIFFERENT_ACCOUNT = "different_account";

const randomBytes = () => crypto.getRandomValues(new Uint8Array(32));

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// PKCE (RFC 7636, S256) for a provider sign-in: the challenge goes with `socialUrl`, the verifier
// with `signInWithToken`, so a one-time token that another app catches is worth nothing to it.
export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(randomBytes());
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

// A nonce for a native sign-in: `hashed` for the provider, `raw` for the core.
export async function createNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = base64Url(randomBytes());
  return { raw, hashed: await sha256Hex(new TextEncoder().encode(raw)) };
}

// What a provider sign-in left in the app's URL when it came back: a one-time token for
// `signInWithToken`, or an error code. Null when the URL is not a return from one.
export function readProviderReturn(url: URL): { token: string } | { error: string } | null {
  const token = url.searchParams.get("login");
  if (token) return { token };
  const error = url.searchParams.get("login_error");
  return error ? { error } : null;
}

// `url` without the return parameters, to replace it in the address bar.
export function withoutProviderReturn(url: URL): URL {
  const clean = new URL(url);
  clean.searchParams.delete("login");
  clean.searchParams.delete("login_error");
  clean.searchParams.delete(PROVIDER_STATE_PARAM);
  return clean;
}

// Provider sign-ins this browser started: each has a random nonce that rides along in
// `return_to` as a query parameter (the core appends `login`/`login_error` to `return_to` and
// keeps its query). Without it, anyone could send a link with their own `login` token and sign the
// victim's app into the sender's account (login CSRF). The desktop app gets the same from its
// pending sign-in. They live in localStorage, not sessionStorage, so a sign-in a framed app
// continues in a new tab (opened with noopener) still finishes there.
export const PROVIDER_STATE_PARAM = "login_state";
const PENDING_KEY = "lydie:provider-sign-ins";
// Long enough to pick an account and pass the provider's own checks.
export const PROVIDER_SIGN_IN_TTL_MS = 10 * 60_000;
// Repeated clicks each start one; the oldest beyond this are dropped.
export const MAX_PENDING_SIGN_INS = 3;

// localStorage, or a stand-in in tests.
export type PendingSignInStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

type PendingSignIn = { nonce: string; expiresAt: number };

// Remembers a new provider sign-in and returns `returnTo` with its nonce, for `socialUrl`.
export function beginProviderSignIn(
  storage: PendingSignInStorage,
  returnTo: string,
  now: number = Date.now(),
): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const live = readPending(storage).filter((p) => p.expiresAt >= now);
  live.push({ nonce, expiresAt: now + PROVIDER_SIGN_IN_TTL_MS });
  writePending(storage, live.slice(-MAX_PENDING_SIGN_INS));
  const url = new URL(returnTo);
  url.searchParams.set(PROVIDER_STATE_PARAM, nonce);
  return url.toString();
}

export type AcceptedProviderReturn =
  | { token: string }
  | { error: string }
  // Not a return from a sign-in this browser started (no, a wrong or an expired nonce, or one used
  // already), or the app is signed in already: the token is dropped unused.
  | { ignored: "no-sign-in" | "mismatch" | "expired" | "signed-in" };

// A provider return in `url`, checked against the sign-ins this browser started; the one it
// matches is used up. Null when the URL is not a return from one. A return never replaces a
// session that is signed in (an expired one may be renewed). The caller strips the URL in every
// case.
export function acceptProviderReturn(
  url: URL,
  storage: PendingSignInStorage,
  options: { signedIn: boolean; now?: number },
): AcceptedProviderReturn | null {
  const result = readProviderReturn(url);
  if (!result) return null;
  const now = options.now ?? Date.now();
  const pending = readPending(storage);
  const nonce = url.searchParams.get(PROVIDER_STATE_PARAM);
  const match = nonce ? pending.find((p) => constantTimeEqual(nonce, p.nonce)) : undefined;
  // Expired ones go too; others (a sign-in still under way in another tab) stay.
  writePending(
    storage,
    pending.filter((p) => p !== match && p.expiresAt >= now),
  );
  if (!match) return { ignored: pending.length === 0 ? "no-sign-in" : "mismatch" };
  if (match.expiresAt < now) return { ignored: "expired" };
  if ("token" in result && options.signedIn) return { ignored: "signed-in" };
  return result;
}

function readPending(storage: PendingSignInStorage): PendingSignIn[] {
  const raw = storage.getItem(PENDING_KEY);
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter(
      (p): p is PendingSignIn => typeof p?.nonce === "string" && typeof p?.expiresAt === "number",
    );
  } catch {
    return [];
  }
}

function writePending(storage: PendingSignInStorage, pending: PendingSignIn[]) {
  if (pending.length === 0) storage.removeItem(PENDING_KEY);
  else storage.setItem(PENDING_KEY, JSON.stringify(pending));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// "expired": a token is stored but the server refused it (401). The user must sign in again; the
// hosted database stays where it is and keeps its unsynced changes until then.
export type SessionState =
  | { status: "signed-out" }
  | { status: "signed-in"; user: SessionUser; token: string }
  | { status: "expired"; user: SessionUser };

export type WorkspaceSummary = {
  id: string;
  name: string;
  // The workspace's name in web app URLs: /w/<slug>.
  slug: string;
  // Its picture (a URL or an SVG data: URL); null: the generated one. Absent from older cores.
  image?: string | null;
  role: "owner" | "admin" | "member" | "guest";
  createdAt: string;
  updatedAt: string;
};

export type TeamspaceSummary = {
  id: string;
  workspaceId: string;
  name: string;
  visibility: "open" | "closed" | "private";
  isDefault: boolean;
  myRole: "owner" | "member" | null;
};

export type SessionOptions = {
  // The core's API origin, e.g. "http://localhost:4100".
  baseUrl: string;
  // Where the bearer token lives (keychain on desktop). Never localStorage for the token if the
  // platform offers something better.
  secrets: SecretStorage;
  fetch?: FetchLike;
  version?: string;
  // This app and its version, e.g. "desktop/2.0.0-alpha.12" (`Lydie-Client`).
  client?: string;
  // How long `check` waits for the server. Default CHECK_TIMEOUT_MS.
  checkTimeoutMs?: number;
  // A sign-out that does not reach the server is made up for at the next `load` or sign-in, for
  // which the token stays in `secrets` until then. Only where that is a real secret store.
  revokeLater?: boolean;
};

export type Session = {
  readonly state: Observable<SessionState>;
  // The core refuses this build as too old: nothing syncs until the app is updated.
  readonly outdated: Observable<boolean>;
  readonly baseUrl: string;
  // Authenticated client for the core's API (`/v1/...`). A 401 marks the session expired, and
  // while it is expired authenticated requests fail at once (an "auth" ApiError) without the
  // network, so pollers in an open window stop reaching the server until the next sign-in.
  readonly api: ApiClient;
  token(): string | null;
  user(): SessionUser | null;
  // The stored token and user, without the network: signed in from them at once, or signed out.
  load(): Promise<SessionState>;
  // Asks the server whether the session is still good (at most `checkTimeoutMs`): fresh details,
  // or expired. Offline or slow: keeps the session as it is.
  check(): Promise<SessionState>;
  // load, then check.
  restore(): Promise<SessionState>;
  // An account with two-step verification rejects with an ApiError whose code is
  // TWO_FACTOR_REQUIRED; `verifySignIn` then finishes it (within ten minutes).
  signIn(input: { email: string; password: string }): Promise<SessionUser>;
  verifySignIn(input: SecondFactor): Promise<SessionUser>;
  signUp(input: { email: string; password: string; name?: string }): Promise<SessionUser>;
  // Where to send a browser to sign in with a provider. It comes back to `returnTo` (the web app,
  // or the desktop app's lydie://auth/callback) with `login=<one-time token>` or `login_error`.
  // `challenge`: from `createPkce`; the token is then exchanged with its verifier only.
  socialUrl(provider: AuthProvider, returnTo: string, challenge?: string): string;
  // The providers this server says it signs in with. Empty when it cannot be reached or does not say.
  signInProviders(): Promise<AuthProvider[]>;
  // Exchanges the one-time token from a provider sign-in for the session.
  signInWithToken(
    token: string,
    options?: SignInAgain & { verifier?: string },
  ): Promise<SessionUser>;
  signInWithApple(identity: AppleIdentity, options?: SignInAgain): Promise<SessionUser>;
  // How the signed-in account can sign in: "credential" (a password), "google", "apple".
  signInMethods(): Promise<string[]>;
  // Revokes the session on the server when reachable and forgets the token either way.
  signOut(): Promise<void>;
  // Asks the server to email a reset link. Answers the same whether or not the address has an
  // account, so it says nothing about which addresses do.
  requestPasswordReset(email: string): Promise<void>;
  // Sets a new password with the token from the emailed link. Every session of the account ends
  // and this does not sign in. A missing, used or expired token rejects with an ApiError coded
  // INVALID_TOKEN.
  resetPassword(input: { token: string; newPassword: string }): Promise<void>;
  // Changes the signed-in account's password. A wrong current password rejects with an ApiError
  // coded INVALID_PASSWORD. signOutOthers ends every other session; the server then replaces this
  // one too, and the new token is taken over here.
  changePassword(input: {
    currentPassword: string;
    newPassword: string;
    signOutOthers?: boolean;
  }): Promise<SessionUser>;
  // Deletes the signed-in account on the server (`account.delete`), then forgets the session.
  // A refusal rejects with an ApiError coded with the reason: password_required,
  // invalid_password, code_required, invalid_code, reauthenticate (sign in again first), or
  // conflict (it owns a workspace with other members).
  // appleAuthorizationCode: from an Apple sign-in just made, for the server to revoke Apple's grant.
  deleteAccount(input: {
    password?: string;
    code?: string;
    appleAuthorizationCode?: string;
  }): Promise<void>;
  // Called when any request with this session's token gets a 401.
  markExpired(): void;
  // Two-step verification of the signed-in account. Turning it on or off replaces the session on
  // the server; the new token is taken over here.
  readonly twoFactor: {
    // Whether the account has a password (an account that only signs in with Google has none, and
    // two-step verification only applies to password sign-ins).
    hasPassword(): Promise<boolean>;
    enable(password: string): Promise<TwoFactorSetup>;
    confirm(code: string): Promise<SessionUser>;
    disable(password: string): Promise<SessionUser>;
    // New backup codes; the old ones stop working.
    backupCodes(password: string): Promise<string[]>;
  };
  // Sets the signed-in person's picture (a URL, or an SVG `data:` URL); null goes back to the
  // generated one. The server copies it to their memberships, so others see it too.
  setImage(image: string | null): Promise<SessionUser>;
  // Callers at the same time share one request.
  workspaces(): Promise<WorkspaceSummary[]>;
  // gettingStarted: the server adds the Getting started page before it answers.
  createWorkspace(input: {
    name: string;
    id?: string;
    gettingStarted?: boolean;
  }): Promise<WorkspaceSummary>;
  teamspaces(workspaceId: string): Promise<TeamspaceSummary[]>;
};

type Stored = { token: string; user: SessionUser };

// How long the session check waits for the server: a stalled connection would otherwise hang for
// the operating system's TCP timeout.
export const CHECK_TIMEOUT_MS = 10_000;

const storageKey = (baseUrl: string) => `lydie.session:${baseUrl}`;

// Where `createSession` keeps the session for an API, in its secret storage.
export const sessionStorageKey = (baseUrl: string) => storageKey(baseUrl.replace(/\/+$/, ""));

// The user of a stored session, from the raw value: for what must know whose database to open
// before there is a session to ask. Null when nobody is signed in.
export function storedSessionUserId(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const id = (JSON.parse(raw) as Partial<Stored> | null)?.user?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export function createSession(options: SessionOptions): Session {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const key = storageKey(baseUrl);
  const state = createObservable<SessionState>({ status: "signed-out" }, jsonEqual);
  const outdated = createObservable(false);

  const token = () => {
    const current = state.get();
    return current.status === "signed-in" ? current.token : null;
  };
  const user = () => {
    const current = state.get();
    return current.status === "signed-out" ? null : current.user;
  };

  const api = createApiClient({
    baseUrl,
    token,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.version ? { version: options.version } : {}),
    ...(options.client ? { client: options.client } : {}),
    onOutdated: (value) => outdated.set(value),
    onUnauthorized: () => markExpired(),
    // Refused once: nothing more goes to the server with it until the next sign-in.
    ended: () => state.get().status === "expired",
  });

  // The token the server refused: `load` does not bring it back as signed in.
  let refused: string | null = null;

  function markExpired() {
    const current = state.get();
    if (current.status === "signed-in") {
      refused = current.token;
      state.set({ status: "expired", user: current.user });
    }
  }

  async function persist(stored: Stored | null) {
    if (stored) await options.secrets.set(key, JSON.stringify(stored));
    else await options.secrets.delete(key);
  }

  // Stores a session and moves to it, in the order they were asked for, so the stored session
  // always ends as the state does. `still`: checked when its turn comes and after the write; when
  // it fails (signed out, or someone else signed in meanwhile), nothing changes.
  let saving: Promise<unknown> = Promise.resolve();
  function save(
    stored: Stored | null,
    next: SessionState,
    still: () => boolean = () => true,
  ): Promise<boolean> {
    const run = saving.then(async () => {
      if (!still()) return false;
      const before = await options.secrets.get(key);
      await persist(stored);
      if (!still()) {
        // Moved on during the write: put back what was stored.
        if (before === null) await options.secrets.delete(key);
        else await options.secrets.set(key, before);
        return false;
      }
      if (next.status === "signed-in") {
        refused = null;
        void revokeEnded();
      }
      state.set(next);
      return true;
    });
    saving = run.catch(() => {});
    return run;
  }

  // Sessions signed out here that the server has not heard of.
  const endedKey = `lydie.ended-sessions:${baseUrl}`;
  let revoking: Promise<void> = Promise.resolve();
  const readEnded = async (): Promise<string[]> => {
    try {
      const value: unknown = JSON.parse((await options.secrets.get(endedKey)) ?? "[]");
      return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
    } catch {
      return [];
    }
  };
  // A build that is too old is refused before the server looks at the token.
  const unheard = (error: unknown) => isApiError(error) && (error.retryable || error.outdated);
  function keepEnded(old: string): Promise<void> {
    revoking = revoking
      .then(async () => {
        const ended = [...(await readEnded()), old];
        await options.secrets.set(endedKey, JSON.stringify(ended));
      })
      .catch(() => {});
    return revoking;
  }
  // Ends a session that is not the current one.
  async function endSession(old: string): Promise<void> {
    if (options.revokeLater) {
      await keepEnded(old);
      return revokeEnded();
    }
    await api
      .send("POST", "/auth/sign-out", {
        auth: false,
        body: {},
        headers: { authorization: `Bearer ${old}` },
        timeoutMs: CHECK_TIMEOUT_MS,
      })
      .catch(() => {});
  }
  function revokeEnded(): Promise<void> {
    if (!options.revokeLater) return Promise.resolve();
    revoking = revoking
      .then(async () => {
        const ended = await readEnded();
        if (ended.length === 0) return;
        const left: string[] = [];
        for (const old of ended) {
          await api
            .send("POST", "/auth/sign-out", {
              auth: false,
              body: {},
              headers: { authorization: `Bearer ${old}` },
              timeoutMs: CHECK_TIMEOUT_MS,
            })
            .catch((error: unknown) => {
              if (unheard(error)) left.push(old);
            });
        }
        if (left.length > 0) await options.secrets.set(endedKey, JSON.stringify(left));
        else await options.secrets.delete(endedKey);
      })
      .catch(() => {});
    return revoking;
  }

  // Still the session of this user (signed in or expired), not signed out or someone else.
  const sameUser = (userId: string) => () => {
    const now = state.get();
    return now.status !== "signed-out" && now.user.id === userId;
  };

  // The workspace list on its way, shared by whoever asks meanwhile with the same token.
  type Listing = { token: string | null; list: Promise<WorkspaceSummary[]> };
  let listing: Listing | null = null;

  let providers: Promise<AuthProvider[]> | null = null;

  // A password sign-in waiting for its second factor.
  let challenge: { value: string; expiresAt: number } | null = null;

  // Turning two-step verification on or off ends the session and starts a new one (Better Auth):
  // keep the new token and the user as the server now sees it. A request still in flight with the
  // old token may have been refused meanwhile (marking the session expired): the new token ends
  // that.
  async function takeOver(response: Response, previous: string): Promise<SessionUser> {
    const current = state.get();
    if (current.status === "signed-out") throw new ApiError("auth", "Not signed in", 401);
    const issued = response.headers.get("set-auth-token") ?? previous;
    state.set({ status: "signed-in", user: current.user, token: issued });
    const data = await api.get<{ user?: Record<string, unknown> } | null>("/auth/get-session");
    const fresh = data?.user ? toUser(data.user) : current.user;
    const next = { status: "signed-in", user: fresh, token: issued } as const;
    if (!(await save({ token: issued, user: fresh }, next, sameUser(current.user.id)))) {
      throw new ApiError("auth", "Signed out meanwhile", 401);
    }
    return fresh;
  }

  async function adopt(
    response: Response,
    data: unknown,
    again: SignInAgain = {},
  ): Promise<SessionUser> {
    const body = data as { token?: string | null; user?: Record<string, unknown> } | null;
    const issued = response.headers.get("set-auth-token") ?? body?.token ?? null;
    if (!issued || !body?.user) {
      throw new Error("The server did not return a session (is email verification required?)");
    }
    return moveTo(issued, toUser(body.user), again);
  }

  async function moveTo(
    issued: string,
    signedIn: SessionUser,
    { sameUserAs }: SignInAgain,
  ): Promise<SessionUser> {
    if (sameUserAs !== undefined && signedIn.id !== sameUserAs) {
      await endSession(issued);
      const message = "That is another account than the one signed in here.";
      throw new ApiError("client", message, null, { code: DIFFERENT_ACCOUNT, message });
    }
    const previous = sameUserAs === undefined ? null : token();
    challenge = null;
    const next = { status: "signed-in", user: signedIn, token: issued } as const;
    const still = sameUserAs === undefined ? undefined : sameUser(sameUserAs);
    if (!(await save({ token: issued, user: signedIn }, next, still))) {
      await endSession(issued);
      throw new ApiError("auth", "Signed out meanwhile", 401);
    }
    if (previous && previous !== issued) void endSession(previous);
    return signedIn;
  }

  async function load(): Promise<SessionState> {
    void revokeEnded();
    const raw = await options.secrets.get(key);
    if (!raw) {
      state.set({ status: "signed-out" });
      return state.get();
    }
    let stored: Stored;
    try {
      stored = JSON.parse(raw) as Stored;
    } catch {
      await save(null, { status: "signed-out" });
      return state.get();
    }
    state.set(
      stored.token === refused
        ? { status: "expired", user: stored.user }
        : { status: "signed-in", user: stored.user, token: stored.token },
    );
    return state.get();
  }

  async function check(): Promise<SessionState> {
    const current = state.get();
    if (current.status !== "signed-in") return current;
    try {
      const data = await api.get<{ user?: Record<string, unknown> } | null>("/auth/get-session", {
        timeoutMs: options.checkTimeoutMs ?? CHECK_TIMEOUT_MS,
      });
      // Signed in or out meanwhile: that is newer than this answer.
      if (state.get() !== current) return state.get();
      if (!data?.user) {
        refused = current.token;
        state.set({ status: "expired", user: current.user });
      } else {
        const fresh = toUser(data.user);
        if (!jsonEqual(fresh, current.user)) {
          await save(
            { token: current.token, user: fresh },
            { status: "signed-in", user: fresh, token: current.token },
            () => state.get() === current,
          );
        }
      }
    } catch {
      // Offline, slow or the server is down: keep working from the stored session. A 401 has
      // marked it expired already.
    }
    return state.get();
  }

  return {
    state,
    outdated,
    baseUrl,
    api,
    token,
    user,
    markExpired,

    load,
    check,
    async restore() {
      await load();
      return check();
    },

    async signIn(input) {
      challenge = null;
      const { response, data } = await api.send("POST", "/auth/sign-in/email", {
        auth: false,
        body: { email: input.email, password: input.password },
      });
      const pending = response.headers.get(TWO_FACTOR_HEADER);
      if ((data as { twoFactorRedirect?: unknown } | null)?.twoFactorRedirect === true) {
        if (!pending) throw new Error("The server asked for a second factor but sent no challenge");
        challenge = { value: pending, expiresAt: Date.now() + 10 * 60_000 };
        throw new ApiError("client", "Enter the code from your authenticator app", 200, {
          code: TWO_FACTOR_REQUIRED,
          message: "Enter the code from your authenticator app",
        });
      }
      return adopt(response, data);
    },

    async verifySignIn(input) {
      if (!challenge || challenge.expiresAt < Date.now()) {
        challenge = null;
        throw new ApiError("client", "The sign-in took too long. Sign in again.", null, {
          code: "two_factor_expired",
          message: "The sign-in took too long. Sign in again.",
        });
      }
      const path =
        input.method === "backup"
          ? "/auth/two-factor/verify-backup-code"
          : "/auth/two-factor/verify-totp";
      const { response, data } = await api.send("POST", path, {
        auth: false,
        body: { code: input.code.replace(/\s+/g, "") },
        headers: { [TWO_FACTOR_HEADER]: challenge.value },
      });
      challenge = null;
      return adopt(response, data);
    },

    async signUp(input) {
      const { response, data } = await api.send("POST", "/auth/sign-up/email", {
        auth: false,
        body: {
          email: input.email,
          password: input.password,
          name: input.name ?? input.email.split("@")[0] ?? input.email,
        },
      });
      return adopt(response, data);
    },

    socialUrl(provider, returnTo, pkce) {
      const url = `${baseUrl}/v1/auth/social/${provider}?return_to=${encodeURIComponent(returnTo)}`;
      return pkce
        ? `${url}&code_challenge=${encodeURIComponent(pkce)}&code_challenge_method=S256`
        : url;
    },

    signInProviders() {
      providers ??= api
        .get<{ providers?: unknown }>("/v1/auth/social", {
          auth: false,
          timeoutMs: CHECK_TIMEOUT_MS,
        })
        .then(
          ({ providers: all }) =>
            PROVIDERS.filter((provider) => Array.isArray(all) && all.includes(provider)),
          () => {
            // Asked again the next time.
            providers = null;
            return [];
          },
        );
      return providers;
    },

    async signInWithToken(oneTime, { verifier, ...again } = {}) {
      const { data } = await api.send("POST", "/auth/one-time-token/verify", {
        auth: false,
        body: { token: oneTime, ...(verifier ? { code_verifier: verifier } : {}) },
      });
      const body = data as { session?: { token?: string }; user?: Record<string, unknown> } | null;
      const issued = body?.session?.token;
      if (!issued || !body?.user) throw new Error("The server did not return a session");
      return moveTo(issued, toUser(body.user), again);
    },

    async signInWithApple(identity, again) {
      const { identityToken, nonce, firstName, lastName, email, authorizationCode } = identity;
      const name = {
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
      };
      const user = {
        ...(firstName || lastName ? { name } : {}),
        ...(email ? { email } : {}),
      };
      const { response, data } = await api.send("POST", "/auth/sign-in/social", {
        auth: false,
        body: {
          provider: "apple",
          idToken: {
            token: identityToken,
            nonce,
            ...(authorizationCode ? { authorizationCode } : {}),
            ...(Object.keys(user).length > 0 ? { user } : {}),
          },
        },
      });
      return adopt(response, data, again);
    },

    async signInMethods() {
      const accounts = await api.get<Array<{ providerId?: string }>>("/auth/list-accounts", {
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      return accounts.flatMap(({ providerId }) => providerId ?? []);
    },

    async signOut() {
      const ending = token();
      if (ending) {
        const timeout = options.revokeLater ? { timeoutMs: CHECK_TIMEOUT_MS } : {};
        const reached = await api.post("/auth/sign-out", undefined, timeout).then(
          () => true,
          (error: unknown) => !unheard(error),
        );
        if (!reached && options.revokeLater) await keepEnded(ending);
      }
      challenge = null;
      await save(null, { status: "signed-out" });
    },

    async deleteAccount(input) {
      if (state.get().status !== "signed-in") throw new ApiError("auth", "Not signed in", 401);
      try {
        await api.send("POST", "/v1/account/delete", { body: input, keepSessionOn401: true });
      } catch (error) {
        const reason = isApiError(error) ? reasonOf(error.body?.details) : null;
        if (!reason || !isApiError(error)) throw error;
        throw new ApiError(error.kind, error.message, error.status, {
          ...error.body!,
          code: reason,
        });
      }
      challenge = null;
      await save(null, { status: "signed-out" });
    },

    async requestPasswordReset(email) {
      await api.send("POST", "/auth/request-password-reset", { auth: false, body: { email } });
    },

    async resetPassword(input) {
      await api.send("POST", "/auth/reset-password", {
        auth: false,
        body: { token: input.token, newPassword: input.newPassword },
      });
    },

    async changePassword(input) {
      const current = state.get();
      if (current.status !== "signed-in") throw new ApiError("auth", "Not signed in", 401);
      const { response, data } = await api.send("POST", "/auth/change-password", {
        body: {
          currentPassword: input.currentPassword,
          newPassword: input.newPassword,
          revokeOtherSessions: input.signOutOthers === true,
        },
      });
      if (!input.signOutOthers) return current.user;
      const issued = (data as { token?: string | null } | null)?.token;
      return takeOver(response, issued ?? current.token);
    },

    async setImage(image) {
      const current = state.get();
      if (current.status !== "signed-in") throw new ApiError("auth", "Not signed in", 401);
      await api.post("/auth/update-user", { image });
      const data = await api.get<{ user?: Record<string, unknown> } | null>(
        "/auth/get-session?disableCookieCache=true",
      );
      const fresh = data?.user ? toUser(data.user) : { ...current.user, image };
      const next = { status: "signed-in", user: fresh, token: current.token } as const;
      // Only onto the same session: a sign-out, a new sign-in or a refused token meanwhile wins.
      if (
        !(await save({ token: current.token, user: fresh }, next, () => token() === current.token))
      ) {
        throw new ApiError("auth", "Signed out meanwhile", 401);
      }
      return fresh;
    },

    twoFactor: {
      async hasPassword() {
        const accounts = await api.get<Array<{ providerId?: string }>>("/auth/list-accounts");
        return accounts.some((account) => account.providerId === "credential");
      },
      async enable(password) {
        const data = await api.post<{ totpURI?: string; backupCodes?: string[] }>(
          "/auth/two-factor/enable",
          { password },
        );
        if (!data.totpURI || !data.backupCodes) throw new Error("The server sent no setup");
        return { uri: data.totpURI, backupCodes: data.backupCodes };
      },
      async confirm(code) {
        const previous = token();
        const { response } = await api.send("POST", "/auth/two-factor/verify-totp", {
          body: { code: code.replace(/\s+/g, "") },
          keepSessionOn401: true,
        });
        return takeOver(response, previous ?? "");
      },
      async disable(password) {
        const previous = token();
        const { response } = await api.send("POST", "/auth/two-factor/disable", {
          body: { password },
        });
        return takeOver(response, previous ?? "");
      },
      async backupCodes(password) {
        const data = await api.post<{ backupCodes?: string[] }>(
          "/auth/two-factor/generate-backup-codes",
          { password },
        );
        if (!data.backupCodes) throw new Error("The server sent no backup codes");
        return data.backupCodes;
      },
    },

    workspaces() {
      const asked = token();
      if (listing?.token === asked) return listing.list;
      const mine: Listing = {
        token: asked,
        // A stalled request would otherwise hold up every later caller.
        list: api
          .get<{ workspaces: WorkspaceSummary[] }>("/v1/workspaces", { timeoutMs: 30_000 })
          .then((data) => data.workspaces)
          .finally(() => {
            if (listing === mine) listing = null;
          }),
      };
      listing = mine;
      return mine.list;
    },
    createWorkspace: (input) => api.post<WorkspaceSummary>("/v1/workspaces", input),
    async teamspaces(workspaceId) {
      return (
        await api.get<{ teamspaces: TeamspaceSummary[] }>(
          `/v1/workspaces/${encodeURIComponent(workspaceId)}/teamspaces`,
        )
      ).teamspaces;
    },
  };
}

function toUser(raw: Record<string, unknown>): SessionUser {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    id: text(raw.id),
    email: text(raw.email),
    name: text(raw.name) || text(raw.email),
    image: typeof raw.image === "string" ? raw.image : null,
    twoFactorEnabled: raw.twoFactorEnabled === true,
    admin: raw.admin === true,
  };
}

// Window scope (plan §4): an immutable startup choice per window.

// "local": the browser's private database or a folder; "hosted": a workspace in the core, synced
// for one signed-in user. A window never changes scope while open: signing in, out or handing a
// local workspace off reopens the window with the new scope.
export type WindowScope =
  | { readonly kind: "local"; readonly workspaceId: string | null }
  | { readonly kind: "hosted"; readonly workspaceId: string };

export function formatScope(scope: WindowScope): string {
  if (scope.kind === "hosted") return `hosted:${scope.workspaceId}`;
  return scope.workspaceId ? `local:${scope.workspaceId}` : "local";
}

export function parseScope(value: string | null | undefined): WindowScope | null {
  if (!value) return null;
  if (value === "local") return Object.freeze({ kind: "local", workspaceId: null });
  const match = /^(local|hosted):(.+)$/.exec(value);
  if (!match) return null;
  return Object.freeze({ kind: match[1] as "local" | "hosted", workspaceId: match[2]! });
}

// The PowerSync database of a signed-in user: every hosted workspace of that user syncs into one
// file (sync streams are per user), and each window filters by its workspace. A different user
// gets a different file, so signing in as someone else never mixes data.
export function hostedDatabaseName(userId: string): string {
  return `lydie-hosted-${userId.replace(/[^A-Za-z0-9_-]/g, "_")}.sqlite`;
}

export type ScopeChoice =
  | { scope: WindowScope; reason: "preferred" | "fallback" }
  // Hosted was preferred, but there is no usable session: show sign-in, or open local.
  | { scope: WindowScope; reason: "needs-sign-in"; wanted: WindowScope };

const SCOPE_KEY = "lydie.scope";

// Remembers which scope the next window opens in, and decides it at startup. The decision is made
// once; the result is frozen and must be passed to everything that opens a database.
export function createScopePreference(storage: KeyValueStorage) {
  return {
    async get(): Promise<WindowScope | null> {
      return parseScope(await storage.get(SCOPE_KEY));
    },
    async set(scope: WindowScope): Promise<void> {
      await storage.set(SCOPE_KEY, formatScope(scope));
    },
    async choose(session: SessionState, fallback: WindowScope): Promise<ScopeChoice> {
      const wanted = parseScope(await storage.get(SCOPE_KEY));
      if (!wanted) return { scope: Object.freeze({ ...fallback }), reason: "fallback" };
      if (wanted.kind === "hosted" && session.status === "signed-out") {
        return { scope: Object.freeze({ ...fallback }), reason: "needs-sign-in", wanted };
      }
      // "expired" still opens hosted: the data is local; sync waits for a new sign-in.
      return { scope: wanted, reason: "preferred" };
    },
  };
}

function reasonOf(details: unknown): string | null {
  const reason = (details as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === "string" ? reason : null;
}
