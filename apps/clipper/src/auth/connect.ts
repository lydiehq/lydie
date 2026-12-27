// "Connect to Lydie": sign in through the browser's sign-in window, pick a workspace on Lydie's
// consent page, and keep the tokens. Runs in the background service worker (`background.ts`): a
// popup closes as soon as the sign-in window takes focus.
import { normaliseApiUrl } from "../connection.ts";
import type { Connection, Deps } from "../connections.ts";
import {
  connectionId,
  forgetClient,
  registeredClient,
  rememberClient,
  saveConnection,
} from "../connections.ts";
import type { ServerMetadata } from "./oauth.ts";
import {
  authorizeUrl,
  ConnectError,
  discover,
  exchangeCode,
  pkce,
  randomToken,
  readRedirect,
  register,
} from "./oauth.ts";

export type ConnectRequest = {
  apiUrl: string;
  // Show the workspace picker even when the server remembers this clipper's consent.
  chooseWorkspace?: boolean;
};

// The browser's part: open `url` in a sign-in window and resolve with the URL it ended on (the
// redirect URI), or reject with the browser's reason.
export type SignInWindow = { redirectUri: string; open(url: string): Promise<string> };

// Chromium's words (identity_constants.h) are the only thing that tells these apart.
const CLOSED = /did not approve/i;
const NOT_LOADED = /could not be loaded/i;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function windowError(error: unknown): ConnectError {
  const text = errorText(error);
  if (CLOSED.test(text)) return new ConnectError("cancelled", "The sign-in window was closed.");
  if (NOT_LOADED.test(text) || /timed out/i.test(text)) {
    return new ConnectError("failed", "Couldn’t reach Lydie. Check your connection and try again.");
  }
  return new ConnectError("failed", `The sign-in window didn’t work: ${text}`);
}

async function signIn(
  request: ConnectRequest,
  meta: ServerMetadata,
  clientId: string,
  window: SignInWindow,
): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = await pkce();
  const state = randomToken(16);
  const url = authorizeUrl(meta, {
    clientId,
    redirectUri: window.redirectUri,
    challenge,
    state,
    ...(request.chooseWorkspace ? { chooseWorkspace: true } : {}),
  });
  const redirected = await window.open(url);
  return { code: readRedirect(redirected, { state, issuer: meta.issuer }), verifier };
}

export async function connect(
  request: ConnectRequest,
  window: SignInWindow,
  deps: Deps,
): Promise<Connection> {
  const apiUrl = normaliseApiUrl(request.apiUrl);
  const { redirectUri } = window;
  const meta = await discover(apiUrl, deps.fetcher);
  const newClient = async () => {
    const id = await register(meta, redirectUri, deps.fetcher);
    await rememberClient(apiUrl, { clientId: id, redirectUri }, deps.store);
    return id;
  };
  const known = await registeredClient(apiUrl, redirectUri, deps.store);
  let clientId = known ?? (await newClient());
  const attempt = () => signIn(request, meta, clientId, window);
  const { code, verifier } = await attempt()
    .catch(async (error: unknown) => {
      // The server answers 400 to a client it no longer knows, which looks like any page that
      // fails to load.
      if (!known || !NOT_LOADED.test(errorText(error))) throw error;
      await forgetClient(apiUrl, deps.store);
      clientId = await newClient();
      return attempt();
    })
    .catch((error: unknown) => {
      throw error instanceof ConnectError ? error : windowError(error);
    });
  const tokens = await exchangeCode(
    meta.token_endpoint,
    { code, verifier, clientId, redirectUri },
    deps.fetcher,
    deps.now(),
  );
  const connection: Connection = {
    id: connectionId(apiUrl, tokens.workspace.id),
    apiUrl,
    workspace: tokens.workspace,
    auth: {
      kind: "oauth",
      clientId,
      tokenEndpoint: meta.token_endpoint,
      ...(meta.revocation_endpoint ? { revocationEndpoint: meta.revocation_endpoint } : {}),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    },
  };
  await saveConnection(connection, deps);
  return connection;
}
