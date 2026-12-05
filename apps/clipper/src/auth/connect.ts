import { normaliseApiUrl } from "../connection.ts";
// "Connect to Lydie": sign in through the browser's sign-in window, pick a workspace on Lydie's
// consent page, and keep the tokens. Runs in the background service worker (`background.ts`): a
// popup closes as soon as the sign-in window takes focus.
import type { Connection, Deps } from "../connections.ts";
import { connectionId, registeredClient, rememberClient, saveConnection } from "../connections.ts";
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
// redirect URI), or reject when the window was closed.
export type SignInWindow = { redirectUri: string; open(url: string): Promise<string> };

export async function connect(
  request: ConnectRequest,
  window: SignInWindow,
  deps: Deps,
): Promise<Connection> {
  const apiUrl = normaliseApiUrl(request.apiUrl);
  const meta = await discover(apiUrl, deps.fetcher);
  let clientId = await registeredClient(apiUrl, window.redirectUri, deps.store);
  if (!clientId) {
    clientId = await register(meta, window.redirectUri, deps.fetcher);
    await rememberClient(apiUrl, { clientId, redirectUri: window.redirectUri }, deps.store);
  }
  const { verifier, challenge } = await pkce();
  const state = randomToken(16);
  const url = authorizeUrl(meta, {
    clientId,
    redirectUri: window.redirectUri,
    challenge,
    state,
    ...(request.chooseWorkspace ? { chooseWorkspace: true } : {}),
  });
  let redirected: string;
  try {
    redirected = await window.open(url);
  } catch {
    throw new ConnectError("cancelled", "The sign-in window was closed.");
  }
  const code = readRedirect(redirected, { state, issuer: meta.issuer });
  const tokens = await exchangeCode(
    meta.token_endpoint,
    { code, verifier, clientId, redirectUri: window.redirectUri },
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
  await saveConnection(connection, deps.store);
  return connection;
}
