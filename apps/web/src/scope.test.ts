import { describe, expect, test } from "bun:test";

import type { WorkspaceScope } from "@lydie/plugin-api/hosted";

import { urlNamesHosted } from "./routes.ts";
import { decideScope, linkedScope, LOCAL } from "./scope.ts";

const A = "0193a5e2-7c3b-7def-8a1b-00000000000a";
const B = "0193a5e2-7c3b-7def-8a1b-00000000000b";
const X = "0193a5e2-7c3b-7def-8a1b-0000000000ff";
const hosted = (workspaceId: string): WorkspaceScope => ({ kind: "hosted", workspaceId });

// The user's workspaces: A is "acme", B is "beta".
const mine: Record<string, string> = { [A]: A, acme: A, [B]: B, beta: B };

const decide = (
  linked: WorkspaceScope | null,
  preferred: WorkspaceScope | null,
  { signedIn = true } = {},
) =>
  decideScope({
    linked,
    preferred,
    signedIn: async () => signedIn,
    resolve: async (ref) => mine[ref] ?? null,
  });

describe("the workspace a window opens", () => {
  test("the URL names it, by slug or id", () => {
    expect(linkedScope("/", "/")).toBeNull();
    expect(linkedScope("/app/", "/app")).toBeNull();
    expect(linkedScope("/", "/w/acme")).toEqual(hosted("acme"));
    expect(linkedScope("/app/", `/app/w/${A}/d/1`)).toEqual(hosted(A));
    expect(linkedScope("/", "/d/1")).toEqual(LOCAL);
    expect(linkedScope("/", "/settings/general")).toEqual(LOCAL);
    // A template's link names no workspace: it opens the one opened last.
    expect(linkedScope("/", "/template/reading-list")).toBeNull();
    expect(urlNamesHosted("/", "/template/reading-list")).toBeNull();
    expect(linkedScope("/", "/settings/security")).toBeNull();
    expect(urlNamesHosted("/", "/settings/security")).toBeNull();
    expect(linkedScope("/", "/w/acme/template/reading-list")).toEqual(hosted("acme"));
  });

  test("the URL's workspace, else the one opened last, else this browser's", async () => {
    expect(await decide(null, null)).toEqual({
      scope: LOCAL,
      wanted: null,
      notice: null,
      isLastForeign: false,
    });
    expect((await decide(null, hosted(A))).scope).toEqual(hosted(A));
    expect((await decide(hosted("beta"), hosted(A))).scope).toEqual(hosted(B));
    expect((await decide(hosted(B), hosted(A))).scope).toEqual(hosted(B));
    expect((await decide(LOCAL, hosted(A))).scope).toEqual(LOCAL);
  });

  test("signed out: this browser's workspace, with the hosted one waiting as it was named", async () => {
    expect(await decide(hosted("acme"), null, { signedIn: false })).toEqual({
      scope: LOCAL,
      wanted: hosted("acme"),
      notice: null,
      isLastForeign: false,
    });
    expect((await decide(null, hosted(A), { signedIn: false })).wanted).toEqual(hosted(A));
    // Signed in afterwards, the slug kept as the preference resolves.
    expect((await decide(null, hosted("acme"))).scope).toEqual(hosted(A));
  });

  test("a link to a workspace that is not the user's opens the last one, and says so", async () => {
    const other = await decide(hosted("elsewhere"), hosted(A));
    expect(other.scope).toEqual(hosted(A));
    expect(other.notice).toBeString();
    expect((await decide(hosted(X), null)).scope).toEqual(LOCAL);
    // Signed in at that link, which made it the one opened last.
    expect((await decide(hosted(X), hosted(X))).scope).toEqual(LOCAL);
    const offline = await decideScope({
      linked: hosted(X),
      preferred: hosted(X),
      signedIn: async () => true,
      resolve: async () => undefined,
    });
    expect(offline.scope).toEqual(hosted(X));
  });

  test("the workspace someone else opened last is not opened for the next person, by any address", async () => {
    // X is theirs, and its slug "elsewhere".
    const foreign = { scope: LOCAL, wanted: null, isLastForeign: true };
    expect(await decide(null, hosted(X))).toEqual({ ...foreign, notice: null });
    expect(await decide(hosted("elsewhere"), hosted(X))).toMatchObject(foreign);
    expect((await decide(hosted("beta"), hosted(X))).scope).toEqual(hosted(B));
    const offline = { linked: null, preferred: hosted(X), signedIn: async () => true };
    const unasked = await decideScope({ ...offline, resolve: async () => undefined });
    expect(unasked).toMatchObject({ scope: hosted(X), isLastForeign: false });
  });
});

test("the entry's quick check agrees with linkedScope", () => {
  const paths = [
    ["/", "/"],
    ["/", "/index.html"],
    ["/", "/w/acme"],
    ["/", "/w/acme/"],
    ["/", "/w/acme/d/x"],
    ["/", "/w/"],
    ["/", "/w"],
    ["/", "/d/a-0193a5e27c3b7def8a1b00000000000a"],
    ["/", "/trash"],
    ["/app/", "/app"],
    ["/app/", "/app/"],
    ["/app/", "/app/w/acme/trash"],
    ["/app/", "/elsewhere/w/acme"],
  ] as const;
  for (const [base, pathname] of paths) {
    const linked = linkedScope(base, pathname);
    expect([pathname, urlNamesHosted(base, pathname)]).toEqual([
      pathname,
      linked ? linked.kind === "hosted" : null,
    ]);
  }
});
