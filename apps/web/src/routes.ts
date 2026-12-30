// Which page a URL is: a page outside the app (no workspace is opened for it), the playground, or
// the workspace. Read by the entry before the app's code loads.
export type Route = "invite" | "share" | "consent" | "reset-password" | "playground" | "workspace";

export function routeOf(pathname: string): Route {
  // The playground (design system and editor check) stays available in development only.
  if (import.meta.env.DEV && pathname.replace(/\/$/, "").endsWith("/playground")) {
    return "playground";
  }
  const base = import.meta.env.BASE_URL ?? "/";
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : pathname.slice(1);
  if (/^invite\/?$/.test(rest)) return "invite";
  if (/^s\/[^/]+/.test(rest)) return "share";
  if (/^oauth\/consent\/?$/.test(rest)) return "consent";
  if (/^reset-password\/?$/.test(rest)) return "reset-password";
  return "workspace";
}

// Pages any workspace can show, whose bare URL (no `w/<slug>/`) does not name this browser's
// workspace: the window opens the workspace opened last, as at the base. `template/<slug>`: the
// "Open in Lydie" link of a template (plugins/templates). `settings/security`: from the password
// reset page and mail.
export function opensLastWorkspace(below: string): boolean {
  return /^(template\/[^/]+|settings\/security)\/?$/.test(below);
}

// Pages every workspace has. A document or a chat belongs to one workspace: its path says nothing in
// another.
const ORIGIN = "https://app.invalid";
const IN_EVERY_WORKSPACE = /^(?:settings|template|trash|search|tasks)(?:\/|$)/;

// The page asked for before a sign-in (a path below the app's base, "/settings/account"), as one to
// open in the workspace the sign-in leads to; null when that is its home. It can come from a link or
// from storage, so it is a path of the app or nothing.
export function pageAfterSignIn(asked: unknown): string | null {
  if (typeof asked !== "string" || !URL.canParse(asked, ORIGIN)) return null;
  const { origin, pathname } = new URL(asked, ORIGIN);
  return origin === ORIGIN && IN_EVERY_WORKSPACE.test(pathname.slice(1)) ? pathname : null;
}

// Whether a URL names a hosted workspace (`w/<slug or id>/…`), the part of `linkedScope`
// (scope.ts) this needs: true or false below the app's base, null at the base itself (the
// preference decides) or outside it. Not `linkedScope` itself: it would bring the contract's
// schemas into the entry (scope.test.ts checks the two agree).
export function urlNamesHosted(base: string, pathname: string): boolean | null {
  if (pathname === base.slice(0, -1)) return null;
  if (!pathname.startsWith(base)) return null;
  const below = pathname.slice(base.length);
  if (below === "" || below === "index.html" || opensLastWorkspace(below)) return null;
  return /^w\/[^/]+/.test(below);
}
