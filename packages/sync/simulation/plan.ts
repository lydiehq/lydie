// What happens in one run: who does what, when, and what goes wrong. Made from a seed, saved as JSON,
// and played the same way for ever. Choices that depend on what is there are numbers from 0 to 1, so a
// step still means something when the ones before it are taken out.
import type { Held, HttpFault } from "./network.ts";
import { Random } from "./random.ts";
import type { Level } from "./server.ts";

export const USERS = ["ada", "ben", "cleo"] as const;

export type Act =
  | { do: "create"; under: number | null; isPrivate: boolean }
  | { do: "rename"; page: number }
  | { do: "move"; page: number; under: number | null }
  | { do: "trash"; page: number }
  | { do: "restore"; page: number }
  | { do: "purge"; page: number }
  | { do: "comment"; page: number }
  | { do: "resolve"; thread: number }
  | { do: "set property"; page: number }
  | { do: "make collection"; page: number }
  | { do: "add row"; page: number }
  | {
      do: "attach";
      page: number;
      type: "image/png" | "application/x-msdownload" | "x/refused-by-storage";
    }
  | { do: "undo" }
  | { do: "redo" }
  // The page's text. A page is opened by being typed in, and stays open until it is closed.
  | { do: "open"; page: number }
  | { do: "type"; page: number; at: number; onNewLine: boolean }
  | { do: "erase"; which: number }
  | { do: "close"; page: number }
  // The app.
  | { do: "background" }
  | { do: "foreground" }
  // The system stops the app where it is, and its connections are gone when it goes on.
  | { do: "suspend" }
  | { do: "resume" }
  | { do: "kill" }
  | { do: "quit" }
  | { do: "launch" }
  | { do: "sign out"; discard: boolean }
  | { do: "sign in"; user: number }
  // What goes wrong around it.
  | { do: "offline" }
  | { do: "online" }
  | { do: "cut"; silent: boolean }
  | { do: "http fault"; fault: HttpFault; on: string | null; times: number }
  | { do: "hold"; on: Held; ms: number }
  | { do: "disk full"; times: number }
  | { do: "slow disk"; ms: number }
  | { do: "slow network"; ms: number }
  // The server's side.
  | { do: "end session" }
  | { do: "grant"; user: number; page: number; level: Level }
  | { do: "server restart"; ms: number };

export type Step = { after: number; device: number; act: Act };
export type Plan = {
  // For everything the steps do not say: how long each thing takes, and every id.
  seed: number;
  // `phone`: its text is typed in a native view and reaches the core through the relay.
  // `released`: typed in the web editor of the versions before this one.
  devices: {
    user: (typeof USERS)[number];
    skew: number;
    phone?: true;
    released?: true;
  }[];
  steps: Step[];
};

// The same people doing the same things, in this version's editors.
export const withoutReleased = (plan: Plan, instead: { phone?: true } = {}): Plan => ({
  ...plan,
  devices: plan.devices.map(({ released, ...device }) =>
    released ? { ...device, ...instead } : device,
  ),
});

export type Shape = { devices?: number; steps?: number };

export function makePlan(seed: number, shape: Shape = {}): Plan {
  const random = new Random(seed ^ 0x51ab1e);
  // Of its own, so that the rest of a seed's plan is what it was.
  const versions = new Random(seed ^ 0x0ed170);
  const count = shape.devices ?? 1 + random.int(3);
  const devices = Array.from({ length: count }, (_, n): Plan["devices"][number] => ({
    // Sometimes one person has two devices.
    user: USERS[random.chance(0.25) ? 0 : n % USERS.length]!,
    skew: random.chance(0.15) ? Math.round(random.between(-300_000, 300_000)) : 0,
    ...(random.chance(0.3) ? { phone: true as const } : {}),
  }));
  for (const device of devices) if (versions.chance(0.15) && !device.phone) device.released = true;
  // Each plan goes in for some things more than for others, or every one would be the same mixture.
  const taste = <T>(items: readonly (readonly [number, T])[]) =>
    items.map(
      ([weight, item]) =>
        [weight * (random.chance(0.2) ? 0 : random.between(0.3, 2)), item] as const,
    );
  const share = () => Math.round(random.next() * 1000) / 1000;
  const under = () => (random.chance(0.5) ? null : share());
  const make = taste<() => Act>([
    [9, () => ({ do: "create", under: under(), isPrivate: random.chance(0.3) })],
    [6, () => ({ do: "rename", page: share() })],
    [4, () => ({ do: "move", page: share(), under: under() })],
    [3, () => ({ do: "trash", page: share() })],
    [2, () => ({ do: "restore", page: share() })],
    [1, () => ({ do: "purge", page: share() })],
    [2, () => ({ do: "comment", page: share() })],
    [1, () => ({ do: "resolve", thread: share() })],
    [2, () => ({ do: "set property", page: share() })],
    [1, () => ({ do: "make collection", page: share() })],
    [2, () => ({ do: "add row", page: share() })],
    [
      2,
      () => ({
        do: "attach",
        page: share(),
        type: random.weighted([
          [4, "image/png"],
          [1, "application/x-msdownload"],
          [1, "x/refused-by-storage"],
        ] as const),
      }),
    ],
    [3, () => ({ do: "undo" })],
    [1, () => ({ do: "redo" })],
    [2, () => ({ do: "open", page: share() })],
    [16, () => ({ do: "type", page: share(), at: share(), onNewLine: random.chance(0.4) })],
    [2, () => ({ do: "erase", which: share() })],
    [6, () => ({ do: "close", page: share() })],
    [2, () => ({ do: "background" })],
    [2, () => ({ do: "foreground" })],
    [1.5, () => ({ do: "suspend" })],
    [2, () => ({ do: "resume" })],
    [2, () => ({ do: "kill" })],
    [1, () => ({ do: "quit" })],
    [3, () => ({ do: "launch" })],
    [0.7, () => ({ do: "sign out", discard: random.chance(0.3) })],
    [0.7, () => ({ do: "sign in", user: random.int(USERS.length) })],
    [4, () => ({ do: "offline" })],
    [4, () => ({ do: "online" })],
    [2, () => ({ do: "cut", silent: random.chance(0.4) })],
    [
      4,
      () => ({
        do: "http fault",
        fault: random.pick<HttpFault>([
          { kind: "request lost" },
          { kind: "answer lost" },
          { kind: "answer lost" },
          { kind: "sent twice" },
          { kind: "status", status: random.pick([500, 502, 429]) },
        ]),
        on: random.pick([null, "upload", "upload", "token", "stream", "checkpoint", "blobs"]),
        times: 1 + random.int(random.chance(0.2) ? 12 : 3),
      }),
    ],
    [
      3,
      () => ({
        do: "hold",
        on: random.pick<Held>(["request", "answer", "stream", "socket up", "socket down"]),
        ms: random.pick([30, 200, 1500, 6000]),
      }),
    ],
    [2, () => ({ do: "disk full", times: 1 + random.int(3) })],
    [1, () => ({ do: "slow disk", ms: random.pick([0, 5, 40]) })],
    [1, () => ({ do: "slow network", ms: random.pick([20, 300, 3000]) })],
    [1, () => ({ do: "end session" })],
    [
      2,
      () => ({
        do: "grant",
        user: random.int(USERS.length),
        page: share(),
        level: random.pick<Level>(["none", "view", "comment", "edit"]),
      }),
    ],
    [0.7, () => ({ do: "server restart", ms: random.pick([50, 3000, 20_000]) })],
  ]);
  const steps = shape.steps ?? 8 + random.int(50);
  // A workspace with nothing in it leaves most steps nothing to do.
  const first: Step[] = Array.from({ length: 2 + random.int(3) }, () => ({
    after: random.int(40),
    device: random.int(count),
    act: { do: "create", under: null, isPrivate: random.chance(0.2) },
  }));
  return {
    seed,
    devices,
    steps: first.concat(
      Array.from({ length: steps }, () => ({
        // Mostly on each other's heels, sometimes after everything else has come to rest.
        after: Math.round(
          random.weighted([
            [5, random.between(0, 30)],
            [4, random.between(30, 700)],
            [2, random.between(700, 5000)],
            [0.6, random.between(5000, 60_000)],
            // Longer than a sync token lives.
            [0.1, random.between(300_000, 900_000)],
          ]),
        ),
        device: random.int(count),
        act: random.weighted(make)(),
      })),
    ),
  };
}
