// Connecting to a Lydie server with OAuth 2.1 (PKCE, a public client): the authorization server
// the core runs for MCP clients. The clipper asks for inbox:write only, so in one workspace
// it can add to the inbox and to the collections set to take clips, and read only the names of
// those collections. The token response names that workspace.
import type { Fetch } from "../connection.ts";
import { normaliseApiUrl } from "../connection.ts";

export const CLIPPER_SCOPE = "inbox:write";

export type ServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
};

export type Workspace = { id: string; name: string; url: string };

export type TokenSet = {
  accessToken: string;
  refreshToken: string;
  // Milliseconds since the epoch.
  expiresAt: number;
  workspace: Workspace;
};

// `cancelled`: the sign-in window was closed. `denied`: the person said no. `revoked`: the refresh
// token is no longer accepted, so only connecting again helps.
export type ConnectFailure = "cancelled" | "denied" | "revoked" | "failed";

export class ConnectError extends Error {
  constructor(
    readonly reason: ConnectFailure,
    message: string,
  ) {
    super(message);
  }
}

const failed = (message: string) => new ConnectError("failed", message);

async function json(response: Response): Promise<Record<string, unknown>> {
  return ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>;
}

// The server's own words, when it has some: OAuth's `error_description`, or the API's
// `{ error: { message } }`.
function serverMessage(body: Record<string, unknown>): string | null {
  if (typeof body.error_description === "string" && body.error_description.trim()) {
    return body.error_description.trim();
  }
  const error = body.error as { message?: unknown } | string | null | undefined;
  if (error && typeof error === "object" && typeof error.message === "string") {
    return error.message.trim() || null;
  }
  return null;
}

// Too busy or broken: nothing it says then is about the person's sign-in.
function checkHealthy(response: Response): void {
  if (response.status === 429 || response.status >= 500) {
    throw failed("Lydie had a problem. Try again in a moment.");
  }
}

async function reach(run: () => Promise<Response>, apiUrl: string): Promise<Response> {
  try {
    return await run();
  } catch {
    throw failed(`${new URL(apiUrl).host} could not be reached.`);
  }
}

export async function discover(apiUrl: string, fetcher: Fetch): Promise<ServerMetadata> {
  const base = normaliseApiUrl(apiUrl);
  const response = await reach(
    () => fetcher(`${base}/.well-known/oauth-authorization-server`),
    base,
  );
  checkHealthy(response);
  const meta = await json(response);
  if (
    !response.ok ||
    typeof meta.authorization_endpoint !== "string" ||
    typeof meta.token_endpoint !== "string"
  ) {
    throw failed(`${new URL(base).host} is not a Lydie server.`);
  }
  return meta as unknown as ServerMetadata;
}

// A public client of our own (RFC 7591), registered once per server and redirect URI.
export async function register(
  meta: ServerMetadata,
  redirectUri: string,
  fetcher: Fetch,
): Promise<string> {
  if (!meta.registration_endpoint) throw failed("This Lydie server doesn’t accept the clipper.");
  const response = await reach(
    () =>
      fetcher(meta.registration_endpoint!, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Lydie Clipper",
          client_uri: "https://lydie.co",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      }),
    meta.issuer,
  );
  checkHealthy(response);
  const body = await json(response);
  if (!response.ok || typeof body.client_id !== "string") {
    throw failed(serverMessage(body) ?? "This Lydie server doesn’t accept the clipper.");
  }
  return body.client_id;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export function authorizeUrl(
  meta: ServerMetadata,
  request: {
    clientId: string;
    redirectUri: string;
    challenge: string;
    state: string;
    // Always show the consent page: without it, a server that remembers this client's consent
    // answers with the workspace it already has, and a second one can't be added.
    chooseWorkspace?: boolean;
  },
): string {
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    code_challenge: request.challenge,
    code_challenge_method: "S256",
    state: request.state,
    scope: CLIPPER_SCOPE,
    ...(request.chooseWorkspace ? { prompt: "consent" } : {}),
  }).toString();
  return url.toString();
}

// The code from where the sign-in window ended, after checking it answers our request (`state`)
// and comes from the server we asked (`iss`, RFC 9207).
export function readRedirect(redirected: string, expected: { state: string; issuer: string }) {
  const params = new URL(redirected).searchParams;
  if (params.get("state") !== expected.state) throw failed("The sign-in didn’t match. Try again.");
  const iss = params.get("iss");
  if (iss && iss !== expected.issuer) throw failed("The sign-in came from another server.");
  const error = params.get("error");
  const description = params.get("error_description")?.trim();
  if (error === "access_denied") {
    throw new ConnectError("denied", description || "The clipper wasn’t allowed.");
  }
  if (error) throw failed(description || "The sign-in didn’t work.");
  const code = params.get("code");
  if (!code) throw failed("The sign-in didn’t work.");
  return code;
}

async function tokenRequest(
  tokenEndpoint: string,
  params: Record<string, string>,
  fetcher: Fetch,
  now: number,
): Promise<TokenSet> {
  const response = await reach(
    () =>
      fetcher(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
      }),
    tokenEndpoint,
  );
  checkHealthy(response);
  const body = await json(response);
  if (!response.ok) {
    if (params.grant_type === "refresh_token" && body.error === "invalid_grant") {
      throw new ConnectError("revoked", "Lydie signed the clipper out. Connect it again.");
    }
    throw failed(serverMessage(body) ?? "The sign-in didn’t work.");
  }
  const workspace = body.workspace as Partial<Workspace> | undefined;
  if (
    typeof body.access_token !== "string" ||
    typeof body.refresh_token !== "string" ||
    typeof workspace?.id !== "string"
  ) {
    throw failed("This Lydie server is too old for the clipper.");
  }
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: now + expiresIn * 1000,
    workspace: { id: workspace.id, name: workspace.name ?? "", url: workspace.url ?? "" },
  };
}

export function exchangeCode(
  tokenEndpoint: string,
  grant: { code: string; verifier: string; clientId: string; redirectUri: string },
  fetcher: Fetch,
  now: number,
): Promise<TokenSet> {
  return tokenRequest(
    tokenEndpoint,
    {
      grant_type: "authorization_code",
      code: grant.code,
      code_verifier: grant.verifier,
      client_id: grant.clientId,
      redirect_uri: grant.redirectUri,
    },
    fetcher,
    now,
  );
}

export function refreshTokens(
  tokenEndpoint: string,
  grant: { refreshToken: string; clientId: string },
  fetcher: Fetch,
  now: number,
): Promise<TokenSet> {
  return tokenRequest(
    tokenEndpoint,
    { grant_type: "refresh_token", refresh_token: grant.refreshToken, client_id: grant.clientId },
    fetcher,
    now,
  );
}

// Ends the connection on the server too (RFC 7009: a refresh token ends its whole grant).
export async function revoke(
  revocationEndpoint: string,
  grant: { refreshToken: string; clientId: string },
  fetcher: Fetch,
): Promise<void> {
  await fetcher(revocationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: grant.refreshToken, client_id: grant.clientId }).toString(),
  }).catch(() => undefined);
}
