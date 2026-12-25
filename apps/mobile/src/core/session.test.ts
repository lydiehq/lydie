import { afterEach, expect, test } from "bun:test";

import { redirectSystemPath } from "../app/+native-intent";
import {
  asMobileApp,
  cloudUrl,
  createMobileSession,
  createSecrets,
  forgetEarlierInstall,
  isLocalAddress,
  ProviderSignInError,
  signInWithGoogle,
} from "./session";
import type { NativeSecrets } from "./session";

const servers: { stop(force: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const user = { id: "u1", email: "maya@example.com", name: "Maya", image: null };

// Google as the browser session sees it: `answer` gets the address the server was asked to return
// to and says where the browser ended up.
async function attempt(answer: (returnTo: URL) => string, clock = [0, 0]) {
  const exchanged: string[] = [];
  let opened = "";
  const times = [...clock];
  const outcome = await signInWithGoogle(
    {
      state: { get: () => ({ status: "signed-out" }), subscribe: () => () => {} },
      socialUrl: (provider, returnTo) =>
        `http://localhost:4100/${provider}?return_to=${encodeURIComponent(returnTo)}`,
      signInWithToken: async (token) => {
        exchanged.push(token);
        return user;
      },
    },
    async (url) => {
      opened = new URL(url).searchParams.get("return_to")!;
      return { type: "success", url: answer(new URL(opened)) };
    },
    () => times.shift() ?? 0,
  ).catch((error: unknown) => (error as ProviderSignInError).code);
  return { outcome, exchanged, opened };
}

const withToken = (url: URL) => `${url.toString()}&login=one-time`;

test("Google comes back with a token for the attempt that is waiting", async () => {
  const { outcome, exchanged, opened } = await attempt(withToken);
  expect(outcome).toEqual(user);
  expect(exchanged).toEqual(["one-time"]);
  expect(opened).toMatch(/^lydie:\/\/auth\/callback\?login_state=[0-9a-f]{64}$/);
});

const OTHER_NONCE = "0".repeat(64);

test.each([
  ["without a nonce", () => "lydie://auth/callback?login=theirs", [0, 0], "mismatch"],
  [
    "with another attempt's nonce",
    () => `lydie://auth/callback?login=theirs&login_state=${OTHER_NONCE}`,
    [0, 0],
    "mismatch",
  ],
  ["after ten minutes", withToken, [0, 10 * 60_000 + 1], "expired"],
  [
    "at another address",
    (url: URL) => withToken(url).replace("lydie://auth/callback", "lydie://elsewhere/callback"),
    [0, 0],
    "unexpected_return",
  ],
])("a return %s never reaches the server", async (_, answer, clock, code) => {
  const { outcome, exchanged } = await attempt(answer, clock);
  expect(outcome).toBe(code);
  expect(exchanged).toEqual([]);
});

test("a sign-in link opened from outside the app goes nowhere, and a page's link still opens", () => {
  const link = "lydie://auth/callback?login=theirs&login_state=x";
  expect(redirectSystemPath({ path: link, initial: false })).toBeNull();
  expect(redirectSystemPath({ path: link, initial: true })).toBe("/");
  expect(redirectSystemPath({ path: "lydie://d/abc", initial: false })).toBe("lydie://d/abc");
});

test("a session with a drawn picture fits the system's store and comes back at the next launch", async () => {
  const picture = `data:image/svg+xml,${"x".repeat(4_600)}`;
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json(
        { token: "t".repeat(40), user: { ...user, image: picture } },
        { headers: { "set-auth-token": "t".repeat(40) } },
      ),
  });
  servers.push(server);
  const values = new Map<string, string>();
  // SecureStore's own rule for keys, and the size every system version takes.
  const native: NativeSecrets = {
    getItemAsync: async (key) => values.get(key) ?? null,
    setItemAsync: async (key, value) => {
      if (!/^[\w.-]+$/.test(key)) throw new Error(`Invalid key ${key}`);
      if (Buffer.byteLength(value) > 2048) throw new Error("Too large");
      values.set(key, value);
    },
    deleteItemAsync: async (key) => void values.delete(key),
  };
  const launch = () =>
    createMobileSession({
      baseUrl: `http://localhost:${server.port}`,
      secrets: createSecrets(native),
      fetch: (input, init) => fetch(input, init),
      version: "0.1.0",
      system: "iPhone",
    });
  await launch().signIn({ email: user.email, password: "password1234" });
  expect(await launch().load()).toEqual({
    status: "signed-in",
    token: "t".repeat(40),
    user: { ...user, twoFactorEnabled: false, admin: false },
  });
});

test("an app installed again does not find the account of the installation before", async () => {
  const baseUrl = "http://localhost:4100";
  const values = new Map([[`lydie.session:${baseUrl}`, JSON.stringify({ token: "t", user })]]);
  const secrets = {
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => void values.set(key, value),
    delete: async (key: string) => void values.delete(key),
  };
  let installed = true;
  const marker = { exists: () => installed, create: () => void (installed = true) };
  await forgetEarlierInstall({ baseUrl, secrets, marker });
  expect(values.size).toBe(1);
  installed = false;
  await forgetEarlierInstall({ baseUrl, secrets, marker });
  expect(values.size).toBe(0);
  expect(installed).toBe(true);
});

test("a request with the token follows no redirect", async () => {
  const reached: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      reached.push(pathname);
      return pathname === "/from" ? Response.redirect("/to") : new Response("ok");
    },
  });
  servers.push(server);
  const send = asMobileApp((input, init) => fetch(input, init), "iPhone");
  const from = `http://localhost:${server.port}/from`;
  const refused = await send(from, { headers: { authorization: "Bearer t" } }).catch(() => null);
  expect(refused).toBeNull();
  expect(reached).toEqual(["/from"]);
});

test("the probe's address check takes this computer and the local network only", () => {
  const local = [
    "http://localhost:4100",
    "http://127.0.0.1:4100",
    "http://192.168.1.20:4100",
    "http://10.0.0.4",
    "http://172.31.0.1",
  ];
  const others = [
    "https://api.example.com",
    "http://localhost.example.com",
    "http://192.168.1.20.example.com",
    "http://localhost@example.com",
    "http://172.32.0.1",
    "http://8.8.8.8",
    "",
  ];
  expect(local.filter((address) => !isLocalAddress(address))).toEqual([]);
  expect(others.filter(isLocalAddress)).toEqual([]);
  // Without TLS an account is for those only.
  expect(others.filter((address) => cloudUrl(address, true))).toEqual(["https://api.example.com"]);
  expect(local.filter((address) => !cloudUrl(address, true))).toEqual([]);
});

test("a release build takes an https address only, unless it runs the probe", () => {
  // As in a release build, there is no `__DEV__` here.
  const probe = process.env.EXPO_PUBLIC_CLOUD_PROBE;
  try {
    delete process.env.EXPO_PUBLIC_CLOUD_PROBE;
    expect(cloudUrl("http://localhost:4100")).toBeNull();
    expect(cloudUrl("http://192.168.1.20:4100")).toBeNull();
    expect(cloudUrl("https://api.example.com/")).toBe("https://api.example.com");
    process.env.EXPO_PUBLIC_CLOUD_PROBE = "1";
    expect(cloudUrl("http://localhost:4100")).toBe("http://localhost:4100");
  } finally {
    if (probe === undefined) delete process.env.EXPO_PUBLIC_CLOUD_PROBE;
    else process.env.EXPO_PUBLIC_CLOUD_PROBE = probe;
  }
});
