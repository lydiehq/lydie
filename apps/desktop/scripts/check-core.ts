// Signs in as the packaged app does, with an account that does not exist, and passes only on the
// core's ordinary refusal: a core that refuses the app itself (not yet deployed with what this
// build sends, or whose minimum app version is above this one) would break every sign-in and
// sign-up in the release.
import { LYDIE_VERSION } from "@lydie/contract";
import { createSession, isApiError } from "@lydie/sync";

import { asDesktopApp, DESKTOP_CLIENT, nodeFetch } from "../src/main/hosted.ts";

const EXPECTED = "INVALID_EMAIL_OR_PASSWORD";
const apiUrl = process.env.LYDIE_API_URL ?? "https://api.lydie.co";

const memory = new Map<string, string>();
const session = createSession({
  baseUrl: apiUrl,
  secrets: {
    get: async (key) => memory.get(key) ?? null,
    set: async (key, value) => void memory.set(key, value),
    delete: async (key) => void memory.delete(key),
  },
  version: LYDIE_VERSION,
  client: DESKTOP_CLIENT,
  fetch: asDesktopApp(nodeFetch),
});

async function attempt(): Promise<{ ok: boolean; retry: boolean; detail: string }> {
  try {
    await session.signIn({ email: "release-check@lydie.invalid", password: "not-a-password-1" });
    return { ok: false, retry: false, detail: "a made-up account signed in" };
  } catch (error) {
    if (!isApiError(error)) return { ok: false, retry: true, detail: String(error) };
    const detail = `${error.status ?? "no answer"} ${error.code}: ${error.message}`;
    if (error.code === EXPECTED) return { ok: true, retry: false, detail };
    return { ok: false, retry: error.kind === "network" || error.kind === "server", detail };
  }
}

let result = await attempt();
for (let tries = 1; !result.ok && result.retry && tries < 3; tries++) {
  await Bun.sleep(5000 * tries);
  result = await attempt();
}

if (result.ok) {
  console.log(`${apiUrl} accepts this build's sign-in (${result.detail})`);
} else {
  console.error(`${apiUrl} refuses this build's sign-in: ${result.detail}`);
  console.error(`Expected ${EXPECTED}. Deploy the hosted core before releasing this build.`);
  process.exit(1);
}
