// Notifications of this phone: whether the server can send them, the permission, and the address Apple
// gives the app on this phone.
import { createObservable, isApiError } from "@lydie/sync";
import type { KeyValueStorage, Observable, Session } from "@lydie/sync";

export type PushState =
  // Not asked yet, or the server could not be reached.
  | "unknown"
  // The server, or this build of the app, does not send them.
  | "unsupported"
  | "off"
  // Turned off for the app in the system's settings, which is the only place to turn it on again.
  | "denied"
  | "on";

export type NativePush = {
  permission(): Promise<"undetermined" | "denied" | "granted">;
  // Shows the system's question, which it asks once.
  request(): Promise<boolean>;
  address(): Promise<PushAddress>;
};

export type PushAddress = {
  platform: "ios";
  token: string;
  // The app's bundle identifier, which Apple calls the topic.
  app: string;
  environment: "production" | "sandbox";
};

export type Push = {
  state: Observable<PushState>;
  // Asks the server and the system, and never the person. Says the address again when it is on, since
  // the system changes it.
  check(): Promise<void>;
  // Only for a press on something that says what it is for.
  turnOn(): Promise<void>;
  turnOff(): Promise<void>;
};

const DEVICES = "/v1/account/push-devices";
const INSTALLATION = "lydie.push.installation";
const chosen = (userId: string) => `lydie.push.on:${userId}`;
// Turning it off must not keep a sign-out waiting.
const OFF_TIMEOUT_MS = 3_000;
const TIMEOUT_MS = 10_000;

export function createPush(options: {
  session: Pick<Session, "api" | "user">;
  kv: KeyValueStorage;
  // Null: this build has no such part.
  native: NativePush | null;
  newId: () => string;
}): Push {
  const { session, kv, native } = options;
  const { api } = session;
  const state = createObservable<PushState>(native ? "unknown" : "unsupported");

  async function here(): Promise<string> {
    const known = await kv.get(INSTALLATION);
    if (known) return known;
    const made = options.newId();
    await kv.set(INSTALLATION, made);
    return made;
  }

  // Said by the server once: it is not asked again before the next launch.
  let hasNone = false;
  // A server without the endpoint answers "No such route"; one that has it, the person's devices.
  async function isSupported(): Promise<boolean | null> {
    if (hasNone) return false;
    try {
      const answer = await api.get<{ devices?: unknown }>(DEVICES, { timeoutMs: TIMEOUT_MS });
      return Array.isArray(answer?.devices);
    } catch (error) {
      hasNone = isApiError(error) && error.status === 404;
      return hasNone ? false : null;
    }
  }

  // Telling the server the address, while it lasts: turning off waits for it, so its own request is
  // the last one.
  let telling: Promise<unknown> | null = null;

  // False when it is not wanted any more, by the time all that takes long before it is done: the person
  // may have signed out, or turned it off.
  async function register(isWanted: () => Promise<boolean>): Promise<boolean> {
    const address = await native!.address();
    const path = `${DEVICES}/${await here()}`;
    if (!(await isWanted())) return false;
    const told = api.request("PUT", path, { body: address, timeoutMs: TIMEOUT_MS });
    telling = told.catch(() => {});
    await told;
    return isWanted();
  }

  return {
    state,
    async check() {
      const user = session.user();
      if (!native || !user) return;
      const supported = await isSupported();
      if (supported === null) return;
      if (!supported) return state.set("unsupported");
      const permission = await native.permission();
      if (permission === "denied") return state.set("denied");
      if (permission !== "granted" || !(await kv.get(chosen(user.id)))) return state.set("off");
      const isWanted = async () =>
        session.user()?.id === user.id && (await kv.get(chosen(user.id))) !== null;
      if (await register(isWanted)) state.set("on");
    },
    async turnOn() {
      const user = session.user();
      if (!native || !user || state.get() === "unsupported") return;
      if (!(await native.request())) return state.set("denied");
      if (!(await register(async () => session.user()?.id === user.id))) return;
      await kv.set(chosen(user.id), "1");
      state.set("on");
    },
    async turnOff() {
      const user = session.user();
      if (!native || !user || !(await kv.get(chosen(user.id)))) return;
      await kv.delete(chosen(user.id));
      state.set("off");
      await Promise.race([telling, new Promise((resolve) => setTimeout(resolve, OFF_TIMEOUT_MS))]);
      await api
        .request("DELETE", `${DEVICES}/${await here()}`, { timeoutMs: OFF_TIMEOUT_MS })
        // The server drops it with the session, or when Apple says the address is gone.
        .catch(() => {});
    },
  };
}

// Where a notification leads. `userId`: whom it was for, who may have signed out since.
export type PushTarget = {
  userId: string;
  workspaceId: string;
  documentId: string;
  threadId: string | null;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function pushTarget(data: unknown): PushTarget | null {
  const { userId, workspaceId, documentId, threadId } = (data ?? {}) as Record<string, unknown>;
  if (typeof userId !== "string" || !userId) return null;
  if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) return null;
  if (typeof documentId !== "string" || !UUID.test(documentId)) return null;
  const thread = typeof threadId === "string" && UUID.test(threadId) ? threadId : null;
  return { userId, workspaceId, documentId, threadId: thread };
}
