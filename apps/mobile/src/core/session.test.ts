import { afterEach, expect, test } from "bun:test";

import type { SecretStorage } from "@lydie/sync";

import { redirectSystemPath } from "../app/+native-intent";
import {
  asMobileApp,
  cloudUrl,
  createMobileSession,
  createSecrets,
  forgetEarlierInstall,
  holdWhileOutdated,
  isLocalAddress,
  OUTDATED_HOLD_MS,
  signInFailure,
  signInWithApple,
  signInWithGoogle,
} from "./session";
import type { AppleCredential, NativeSecrets } from "./session";

const servers: { stop(force: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const user = { id: "u1", email: "maya@example.com", name: "Maya", image: null };

function memorySecrets() {
  const values = new Map<string, string>();
  const secrets: SecretStorage = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
  return { values, secrets };
}

const codeOf = (error: unknown) => (error as { code?: string }).code;

const sha256 = (text: string, encoding: "hex" | "base64url") =>
  new Bun.CryptoHasher("sha256").update(text).digest(encoding);

// Google as the browser session sees it: `answer` gets the address the server was asked to return
// to and says where the browser ended up.
async function attempt(answer: (returnTo: URL) => string, clock = [0, 0]) {
  const exchanged: { token: string; verifier: string | undefined }[] = [];
  let challenge: string | undefined;
  let opened = "";
  const { secrets, values } = memorySecrets();
  const times = [...clock];
  const outcome = await signInWithGoogle(
    {
      state: { get: () => ({ status: "signed-out" }), subscribe: () => () => {} },
      socialUrl(provider, returnTo, given) {
        challenge = given;
        return `http://localhost:4100/${provider}?return_to=${encodeURIComponent(returnTo)}`;
      },
      signInWithToken: async (token, options) => {
        exchanged.push({ token, verifier: options?.verifier });
        return user;
      },
    },
    secrets,
    async (url) => {
      opened = new URL(url).searchParams.get("return_to")!;
      return { type: "success", url: answer(new URL(opened)) };
    },
    { now: () => times.shift() ?? 0 },
  ).catch(codeOf);
  return { outcome, exchanged, opened, challenge, left: values.size };
}

const withToken = (url: URL) => `${url.toString()}&login=one-time`;

test("Google comes back with a token for the attempt that is waiting", async () => {
  const { outcome, exchanged, opened, challenge, left } = await attempt(withToken);
  expect(outcome).toEqual(user);
  expect(exchanged.map(({ token }) => token)).toEqual(["one-time"]);
  expect(exchanged[0]!.verifier).toMatch(/^[\w-]{43}$/);
  expect(challenge).toBe(sha256(exchanged[0]!.verifier!, "base64url"));
  expect(left).toBe(0);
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
  const { outcome, exchanged, left } = await attempt(answer, clock);
  expect(outcome).toBe(code);
  expect(exchanged).toEqual([]);
  expect(left).toBe(0);
});

test("a sign-in that was started over is ignored when it comes back, and the newer one finishes", async () => {
  const { secrets, values } = memorySecrets();
  const exchanged: string[] = [];
  const start = () => {
    let comeBack!: (token: string) => void;
    let opened = () => {};
    const isOpen = new Promise<void>((resolve) => (opened = resolve));
    const done = signInWithGoogle(
      {
        state: { get: () => ({ status: "signed-out" }), subscribe: () => () => {} },
        socialUrl: (_, returnTo) => `http://localhost:4100/?to=${encodeURIComponent(returnTo)}`,
        signInWithToken: async (token) => {
          exchanged.push(token);
          return user;
        },
      },
      secrets,
      (url) =>
        new Promise((resolve) => {
          const returnTo = new URL(url).searchParams.get("to")!;
          comeBack = (token) => resolve({ type: "success", url: `${returnTo}&login=${token}` });
          opened();
        }),
    ).catch(codeOf);
    return { done, isOpen, comeBack: (token: string) => comeBack(token) };
  };
  const first = start();
  await first.isOpen;
  const second = start();
  await second.isOpen;
  first.comeBack("first");
  expect(await first.done).toBe("mismatch");
  expect(exchanged).toEqual([]);
  second.comeBack("second");
  expect(await second.done).toEqual(user);
  expect(exchanged).toEqual(["second"]);
  expect(values.size).toBe(0);
});

const credential: AppleCredential = {
  identityToken: "identity",
  authorizationCode: "authorization",
  email: "maya@example.com",
  fullName: { givenName: "Maya", familyName: null },
};

test("Apple gets the nonce's hash and the server the nonce, with the name Apple gave", async () => {
  const bodies: unknown[] = [];
  const session = createMobileSession({
    baseUrl: "https://api.example.com",
    secrets: memorySecrets().secrets,
    fetch: async (_, init) => {
      bodies.push(JSON.parse(init?.body as string));
      return Response.json({ redirect: false, token: "t", user });
    },
    version: "0.1.0",
    system: "iPhone",
  });
  let hashed = "";
  const signedIn = await signInWithApple(session, async (nonce) => {
    hashed = nonce;
    return credential;
  });
  expect(signedIn?.authorizationCode).toBe("authorization");
  expect(session.token()).toBe("t");
  const [body] = bodies as { idToken: { nonce: string } }[];
  expect(body).toEqual({
    provider: "apple",
    idToken: {
      token: "identity",
      nonce: expect.any(String),
      user: { name: { firstName: "Maya" }, email: "maya@example.com" },
    },
  } as never);
  expect(hashed).toBe(sha256(body!.idToken.nonce, "hex"));
});

test("closing Apple's sheet is no failure, and what Apple or the server refuses is said plainly", async () => {
  const refusedBy = (status: number, body: unknown) =>
    createMobileSession({
      baseUrl: "https://api.example.com",
      secrets: memorySecrets().secrets,
      fetch: async () => Response.json(body, { status }),
      version: "0.1.0",
      system: "iPhone",
    });
  const session = refusedBy(404, { code: "PROVIDER_NOT_FOUND", message: "Provider not found" });
  const failing = (code: string) => () => Promise.reject(Object.assign(new Error(), { code }));
  expect(await signInWithApple(session, failing("ERR_REQUEST_CANCELED"))).toBeNull();
  const failure = (run: Promise<unknown>) => run.then(() => null, signInFailure);
  expect(await failure(signInWithApple(session, failing("ERR_REQUEST_UNKNOWN")))).toEqual({
    kind: "refused",
    message: "Signing in with Apple did not work. Try again.",
  });
  const ask = async () => credential;
  expect(await failure(signInWithApple(session, ask))).toMatchObject({ kind: "no-apple" });
  const linked = (message: string) =>
    failure(signInWithApple(refusedBy(401, { code: "OAUTH_LINK_ERROR", message }), ask));
  expect(await linked("account not linked")).toMatchObject({
    message: "There is already an account with this email. Sign in the way you did before.",
  });
  expect(await linked("Use Google for this address.")).toMatchObject({
    message: "Use Google for this address.",
  });
});

test("a build the server refuses as too old asks again only after a while", async () => {
  let now = 0;
  let asked = 0;
  let status = 426;
  const send = holdWhileOutdated(
    async () => {
      asked++;
      return Response.json({ error: { code: "client_outdated", message: "Old" } }, { status });
    },
    () => now,
  );
  for (let i = 0; i < 5; i++) {
    const response = await send("https://api.example.com/v1/sync/token");
    expect(response.status).toBe(426);
    expect(await response.json()).toEqual({ error: { code: "client_outdated", message: "Old" } });
  }
  expect(asked).toBe(1);
  now = OUTDATED_HOLD_MS;
  status = 200;
  expect((await send("https://api.example.com/v1/sync/token")).status).toBe(200);
  expect((await send("https://api.example.com/v1/sync/token")).status).toBe(200);
  expect(asked).toBe(3);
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
