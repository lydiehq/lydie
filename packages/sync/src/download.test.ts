import { afterEach, beforeEach, expect, jest, setSystemTime, test } from "bun:test";

import { createDownloadWatch } from "./download.ts";
import type { DownloadWatch } from "./download.ts";

const NOW = Date.UTC(2027, 0, 4, 9);
const REFUSED = 'HTTP : {"error":{"code":"PSYNC_S2103","description":"JWT has expired"}}';
let watch: DownloadWatch;
let renewals = 0;
let tokenEndsAt: number | null = null;

beforeEach(() => {
  setSystemTime(NOW);
  renewals = 0;
  tokenEndsAt = NOW + 300_000;
  watch = createDownloadWatch({
    tokenEndsAt: () => tokenEndsAt,
    renew: () => renewals++,
    onChange: () => {},
  });
});
afterEach(() => {
  watch.reset();
  setSystemTime();
});

type Flow = { downloadError?: Error; uploadError?: Error };
const say = (at: "connecting" | "connected" | "gone", dataFlowStatus: Flow = {}) =>
  watch.see({
    connected: at === "connected",
    connecting: at === "connecting",
    dataFlowStatus,
  } as never);
// As PowerSync tells it: the error while it is still connected, then that the stream is gone.
const fail = (at: "connecting" | "connected", message: string) => {
  const flow = { downloadError: new Error(message) };
  say(at, flow);
  say("gone", flow);
};

// The connection made with a renewed token, which has no error yet.
const begin = () => say("connecting");

test("a stream that broke once is taken up again, and nothing is said", () => {
  say("connected");
  fail("connected", "terminated");
  expect(watch.state).toBe("retrying");
  say("connecting", { downloadError: new Error("terminated") });
  expect(watch.state).toBe("retrying");
  say("connected");
  expect(watch.state).toBe("well");
  expect(renewals).toBe(0);
});

test("one that fails again has failed", () => {
  say("connected");
  fail("connected", "terminated");
  fail("connecting", "HTTP Bad gateway: 502");
  expect(watch.state).toBe("failed");
});

test("a token at its end is renewed as the stream ends, before anything is asked with it", () => {
  say("connected");
  tokenEndsAt = NOW + 30_000;
  say("gone");
  expect([renewals, watch.state]).toEqual([1, "retrying"]);
});

test("a refused token is renewed at once, and a fresh one that is refused means signing in", () => {
  say("connected");
  fail("connected", "terminated");
  fail("connecting", REFUSED);
  expect([renewals, watch.state]).toEqual([1, "retrying"]);
  begin();
  fail("connecting", REFUSED);
  expect([renewals, watch.state]).toEqual([1, "refused"]);
  say("connected");
  expect(watch.state).toBe("well");
});

test("what fails with a fresh token, and once more, has failed", () => {
  say("connected");
  fail("connecting", REFUSED);
  begin();
  fail("connecting", "network down");
  expect(watch.state).toBe("retrying");
  fail("connecting", "network down");
  expect([renewals, watch.state]).toEqual([1, "failed"]);
});

test("a write checkpoint refused for its token renews it too", () => {
  say("connected");
  const flow = {
    uploadError: new Error("Received 401 -  when getting from /write-checkpoint2.json"),
  };
  say("connected", flow);
  say("connected", flow);
  expect([renewals, watch.state]).toEqual([1, "retrying"]);
});

test("a clock that is wrong does not make it ask for tokens without end", () => {
  tokenEndsAt = NOW - 1;
  for (let i = 0; i < 5; i++) {
    say("connected");
    fail("connected", "terminated");
  }
  expect(renewals).toBe(1);
  setSystemTime(NOW + 61_000);
  say("connected");
  fail("connected", "terminated");
  expect(renewals).toBe(2);
});

test("coming to the foreground renews a token that has ended, and leaves a good one", () => {
  say("connected");
  watch.look();
  expect(renewals).toBe(0);
  setSystemTime(NOW + 600_000);
  watch.look();
  watch.look();
  expect(renewals).toBe(1);
});

test("after a time offline, the refusal of an old token is not told", () => {
  say("connected");
  fail("connected", "network down");
  fail("connecting", "network down");
  expect(watch.state).toBe("failed");
  setSystemTime(NOW + 600_000);
  say("connecting", { downloadError: new Error(REFUSED) });
  expect(watch.state).toBe("retrying");
  say("gone", { downloadError: new Error(REFUSED) });
  expect([renewals, watch.state]).toEqual([1, "retrying"]);
});

test("a token that was renewed, and expired before it was of use, is renewed again", () => {
  say("connected");
  fail("connected", "terminated");
  fail("connecting", REFUSED);
  fail("connecting", "network down");
  expect(renewals).toBe(1);
  setSystemTime(NOW + 600_000);
  fail("connecting", REFUSED);
  expect([renewals, watch.state]).toEqual([2, "retrying"]);
  tokenEndsAt = NOW + 900_000;
  begin();
  fail("connecting", REFUSED);
  expect(watch.state).toBe("refused");
});

test("what the replaced connection still says is not the new token's refusal", () => {
  say("connected");
  const flow = {
    uploadError: new Error("Received 401 -  when getting from /write-checkpoint2.json"),
  };
  say("connected", flow);
  say("connected", flow);
  say("gone", flow);
  expect([renewals, watch.state]).toEqual([1, "retrying"]);
  begin();
  expect(watch.state).toBe("retrying");
  fail("connecting", REFUSED);
  expect(watch.state).toBe("refused");
});

test("a new connection that is never heard to begin is judged all the same", () => {
  say("connected");
  fail("connecting", REFUSED);
  setSystemTime(NOW + 10_000);
  fail("connecting", REFUSED);
  expect(watch.state).toBe("refused");
});

test("a stream that ended well is forgotten once the next try has begun", () => {
  jest.useFakeTimers({ now: NOW });
  try {
    say("connected");
    say("gone");
    expect(watch.state).toBe("retrying");
    jest.advanceTimersByTime(14_000);
    say("connecting");
    say("connecting", { downloadError: new Error("terminated") });
    jest.advanceTimersByTime(2_000);
    expect(watch.state).toBe("retrying");
  } finally {
    jest.useRealTimers();
  }
});
