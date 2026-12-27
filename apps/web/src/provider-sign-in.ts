// Signing in with a provider from a page of the web app: the page (or, in a frame, a new tab)
// leaves for the provider and a page comes back with a one-time token. What the page meant to do
// next rides along in localStorage under the sign-in's nonce, so a return in another tab (opened
// with noopener, which shares no sessionStorage) still has it.
import {
  acceptProviderReturn,
  beginProviderSignIn,
  MAX_PENDING_SIGN_INS,
  PROVIDER_SIGN_IN_TTL_MS,
  PROVIDER_STATE_PARAM,
  withoutProviderReturn,
} from "@lydie/sync";
import type { AuthProvider, PendingSignInStorage, Session } from "@lydie/sync";

import { toHostedError } from "./hosted.ts";

const INTENTS_KEY = "lydie:sign-in-intents";

type Stored = Record<string, { intent: unknown; expiresAt: number }>;

function readIntents(storage: PendingSignInStorage, now: number): Stored {
  try {
    const all = JSON.parse(storage.getItem(INTENTS_KEY) ?? "{}") as Stored;
    return Object.fromEntries(Object.entries(all).filter(([, s]) => s.expiresAt >= now));
  } catch {
    return {};
  }
}

function writeIntents(storage: PendingSignInStorage, intents: Stored) {
  const kept = Object.entries(intents).slice(-MAX_PENDING_SIGN_INS);
  if (kept.length === 0) storage.removeItem(INTENTS_KEY);
  else storage.setItem(INTENTS_KEY, JSON.stringify(Object.fromEntries(kept)));
}

export type ProviderSignIn = { url: string; nonce: string };

// The provider's URL for a sign-in that comes back to `returnTo` (an absolute URL), remembering
// `intent` for the page that comes back.
export function beginSignIn(
  session: Pick<Session, "socialUrl">,
  provider: AuthProvider,
  options: { returnTo: string; intent: unknown; storage?: PendingSignInStorage; now?: number },
): ProviderSignIn {
  const storage = options.storage ?? localStorage;
  const now = options.now ?? Date.now();
  const back = beginProviderSignIn(storage, options.returnTo, now);
  const nonce = new URL(back).searchParams.get(PROVIDER_STATE_PARAM) ?? "";
  const intents = readIntents(storage, now);
  intents[nonce] = { intent: options.intent, expiresAt: now + PROVIDER_SIGN_IN_TTL_MS };
  writeIntents(storage, intents);
  return { url: session.socialUrl(provider, back), nonce };
}

// Forgets what a sign-in meant to do next (it was cancelled here): if it still comes back, it only
// signs in.
export function forgetSignIn(nonce: string, storage: PendingSignInStorage = localStorage): void {
  const intents = readIntents(storage, Date.now());
  delete intents[nonce];
  writeIntents(storage, intents);
}

export type FinishedSignIn<I> = { intent: I | null; error: string | null };

// Run once at startup: a return from a sign-in this browser started becomes the session (an error
// code otherwise) and its URL parameters leave the address bar. Null when the page is not such a
// return, or it is ignored (see acceptProviderReturn).
export async function finishSignIn<I>(
  session: Pick<Session, "load" | "state" | "signInWithToken">,
  options: { url?: URL; storage?: PendingSignInStorage; replaceUrl?: (url: URL) => void } = {},
): Promise<FinishedSignIn<I> | null> {
  const here = options.url ?? new URL(window.location.href);
  if (!here.searchParams.has("login") && !here.searchParams.has("login_error")) return null;
  const storage = options.storage ?? localStorage;
  const current = await session.load().catch(() => session.state.get());
  const result = acceptProviderReturn(here, storage, {
    signedIn: current.status === "signed-in",
  });
  if (!result) return null;
  // The token is single-use; keep it out of the history and of reloads.
  const replaceUrl =
    options.replaceUrl ??
    ((url: URL) => window.history.replaceState(window.history.state, "", url.toString()));
  replaceUrl(withoutProviderReturn(here));
  const nonce = here.searchParams.get(PROVIDER_STATE_PARAM);
  const intents = readIntents(storage, Date.now());
  const intent = nonce && nonce in intents ? (intents[nonce]!.intent as I) : null;
  if (nonce && nonce in intents) {
    delete intents[nonce];
    writeIntents(storage, intents);
  }
  if ("ignored" in result) return null;
  if ("error" in result) return { intent, error: result.error };
  try {
    await session.signInWithToken(result.token);
  } catch (error) {
    return { intent, error: toHostedError(error).code ?? "failed" };
  }
  return { intent, error: null };
}
