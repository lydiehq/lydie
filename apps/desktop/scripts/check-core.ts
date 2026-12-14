// Signs in as the packaged app does, with an account that does not exist, and passes only on the
// core's ordinary refusal: a core that refuses the app itself (not yet deployed with what this
// build sends, or whose minimum app version is above this one) would break every sign-in and
// sign-up in the release. Then asks it to send a Google sign-in back to where this build listens.
import { LYDIE_VERSION } from "@lydie/contract";
import { createSession, isApiError } from "@lydie/sync";

import { asDesktopApp, DESKTOP_CLIENT, nodeFetch } from "../src/main/hosted.ts";
import { RETURN_HOST, RETURN_PATH } from "../src/main/sign-in-return.ts";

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

// The address this build asks the core to send a Google sign-in back to: a core from before it
// answers 400, and the browser would stop there on every sign-in with Google.
async function providerReturn(): Promise<{ ok: boolean; retry: boolean; detail: string }> {
  const returnTo = `http://${RETURN_HOST}:49152${RETURN_PATH}`;
  try {
    const response = await nodeFetch(session.socialUrl("google", returnTo));
    const detail = `${response.status} for a sign-in returning to ${returnTo}`;
    return { ok: response.status === 302, retry: response.status >= 500, detail };
  } catch (error) {
    return { ok: false, retry: true, detail: String(error) };
  }
}

if (result.ok) {
  console.log(`${apiUrl} accepts this build's sign-in (${result.detail})`);
  let back = await providerReturn();
  for (let tries = 1; !back.ok && back.retry && tries < 3; tries++) {
    await Bun.sleep(5000 * tries);
    back = await providerReturn();
  }
  if (!back.ok) {
    console.error(`${apiUrl} refuses where this build receives a Google sign-in: ${back.detail}`);
    console.error("Expected 302. Deploy the hosted core before releasing this build.");
    process.exit(1);
  }
  console.log(`${apiUrl} sends a Google sign-in back to this build (${back.detail})`);
} else {
  console.error(`${apiUrl} refuses this build's sign-in: ${result.detail}`);
  console.error(`Expected ${EXPECTED}. Deploy the hosted core before releasing this build.`);
  process.exit(1);
}
