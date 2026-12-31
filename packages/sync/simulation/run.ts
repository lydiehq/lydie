// Plays a plan, then lets everything heal and checks what must be true whatever happened.
import * as Y from "yjs";

import { Device, LEAK_MS } from "./device.ts";
import { QUIET_MS, SURVIVES_MS } from "./facts.ts";
import type { Kind, Violation } from "./facts.ts";
import type { Act, Plan, Step } from "./plan.ts";
import { USERS } from "./plan.ts";
import { SimulatedServer } from "./server.ts";
import { inWorld, World } from "./world.ts";

export type Report = {
  violations: Violation[];
  // The same for every run of one plan.
  digest: string;
  events: number;
  // How much of the simulated time went by, in seconds.
  seconds: number;
  requests: number;
  statements: number;
  operations: number;
  log: string[];
};

const STAYING_ERROR = "an error that stays with nothing to send";
// Everything is well again: how long until it must have come together.
const HEALED_MS = 15 * 60_000;

// After one of these the person may be told that something is wrong.
const TOLD = new Set<Act["do"]>([
  "sign out",
  "sign in",
  "offline",
  "cut",
  "http fault",
  "hold",
  "disk full",
  "slow disk",
  "slow network",
  "end session",
  "server restart",
]);

export type RunOptions = { log?: boolean; traceTimers?: boolean };

export async function play(plan: Plan, options: RunOptions = {}): Promise<Report> {
  const world = new World(plan.seed);
  world.isLogging = options.log ?? false;
  world.traceOrigins = options.traceTimers ?? false;
  return inWorld(world, async () => {
    const server = new SimulatedServer(world, USERS);
    const isCalm = !plan.steps.some(
      ({ act }) => TOLD.has(act.do) || (act.do === "attach" && act.type === "x/refused-by-storage"),
    );
    const devices = plan.devices.map(
      ({ user, skew, phone, released }, n) =>
        new Device(
          world,
          server,
          `d${n + 1}`,
          user,
          skew,
          phone ? "phone" : released ? "released" : "web",
          isCalm,
        ),
    );
    for (const device of devices) {
      void device.launch().then(() => {
        const { app } = device;
        if (app) return world.as(app.process, () => device.signIn(device.user));
      });
    }
    await world.advance(3_000);
    for (const step of plan.steps) {
      await world.advance(step.after);
      const device = devices[step.device % devices.length];
      if (device) apply(server, device, step);
    }
    const violations = await checkHealed(world, server, devices);
    const sum = (read: (device: Device) => number) => devices.reduce((n, d) => n + read(d), 0);
    return {
      violations,
      digest: world.digest,
      events: world.events,
      seconds: Math.round(world.now / 1000),
      requests: sum((d) => d.link.requests),
      statements: sum((d) => [...d.files.values()].reduce((n, f) => n + f.statements, 0)),
      operations: server.ledger.size,
      log: world.log,
    };
  });
}

function apply(server: SimulatedServer, device: Device, { act }: Step): void {
  // Nobody can do anything in it, and only the system ends or resumes it.
  if (device.app?.process.asleep && (act.do === "quit" || act.do === "sign in")) return;
  switch (act.do) {
    case "suspend":
      return device.suspend();
    case "resume":
      return device.resume();
    case "launch":
      void device.launch().catch(() => {});
      return;
    case "kill":
      return device.kill();
    case "quit":
      void device.quit().catch(() => {});
      return;
    case "sign in": {
      const { app } = device;
      if (app)
        void device.world.as(app.process, () => device.signIn(USERS[act.user]!)).catch(() => {});
      return;
    }
    case "offline":
      return device.link.setOnline(false);
    case "online":
      return device.link.setOnline(true);
    case "cut":
      return device.link.cut(act.silent ? "silent" : "closed");
    case "http fault":
      for (let i = 0; i < act.times; i++) device.link.faults.push({ fault: act.fault, on: act.on });
      return;
    case "hold":
      device.link.holds.push({ on: act.on, ms: act.ms });
      return;
    case "disk full":
      for (const file of device.files.values()) file.failing += act.times;
      return;
    case "slow disk":
      for (const file of device.files.values()) file.slow = act.ms;
      return;
    case "slow network":
      device.link.latency = [act.ms / 4, act.ms];
      return;
    case "end session":
      return server.revoke(device.user);
    case "grant": {
      const pages = [...server.ports.state.docs.values()].sort((a, b) =>
        a.title < b.title ? -1 : 1,
      );
      const page = pages[Math.floor(act.page * pages.length)];
      if (page) server.grant(USERS[act.user]!, page.id, act.level);
      return;
    }
    case "server restart":
      return server.restart(act.ms);
    default:
      return device.act(act);
  }
}

async function checkHealed(
  world: World,
  server: SimulatedServer,
  devices: readonly Device[],
): Promise<Violation[]> {
  const violations: Violation[] = [];
  const say: Say = (kind, detail) => violations.push({ kind, detail });

  world.note("— healed —");
  const heal = async () => {
    await world.until(() => server.isUp, 60_000);
    for (const device of devices) {
      const { link } = device;
      link.faults.length = 0;
      link.holds.length = 0;
      link.latency = [5, 60];
      link.setOnline(true);
      device.resume();
      for (const file of device.files.values()) {
        file.failing = 0;
        file.slow = 0;
      }
    }
  };
  await heal();
  // Whenever the app says that the session ended, the person signs in again.
  const signInAgain = () => {
    for (const device of devices) {
      const { app } = device;
      if (app?.parts && app.session.state.get().status === "expired")
        void world.as(app.process, () => device.signIn(device.user)).catch(() => {});
    }
  };
  const within = (ms: number, done: () => boolean) =>
    world.until(() => {
      signInAgain();
      return done();
    }, ms);
  const bringBack = async () => {
    for (const device of devices) {
      await world.until(() => !device.app?.isLeaving, 60_000);
      if (!device.app) void device.launch().catch(() => {});
      await world.until(
        () => (device.app ? device.app.session.state.get() !== null : false),
        5_000,
      );
    }
    // A session that ended is signed in to again, as the person is asked to.
    for (let times = 0; times < 5; times++) {
      await world.advance(3_000);
      for (const device of devices) {
        const { app } = device;
        // It could not open its database, says so, and is started again.
        if (app && !app.parts && !app.isOpening && app.session.state.get().status === "signed-in") {
          device.kill();
          void device.launch().catch(() => {});
        } else if (app && app.session.state.get().status !== "signed-in")
          void world.as(app.process, () => device.signIn(device.user)).catch(() => {});
      }
    }
  };
  await bringBack();

  // PowerSync's own queue too: rows of others are not shown while it holds one.
  const waits = (device: Device) => {
    const count = (table: string) =>
      Number(device.file(device.user).read(`SELECT count(*) AS n FROM ${table}`)[0]?.n ?? 0);
    const files = device.app?.parts?.status.get().pendingUploads ?? 0;
    const waiting = { changes: count("operation_log"), rows: count("ps_crud"), files };
    return Object.values(waiting).some((n) => n > 0) ? JSON.stringify(waiting) : null;
  };
  if (!(await within(QUIET_MS, () => devices.every((device) => !waits(device)))))
    for (const device of devices) {
      const waiting = waits(device);
      if (waiting) say("a change waits", `${device.name}: ${waiting}`);
    }

  const maySend = (device: Device, id: string) => {
    const doc = server.ports.state.docs.get(id);
    const level = server.level(device.user, id);
    return doc && !doc.deletedAt && (level === "edit" || level === "full");
  };
  // An open page keeps text that the server will not have, and the status says so for as long.
  const isRefused = (device: Device) =>
    Object.entries(device.app?.parts?.collab?.status.get().documents ?? {}).every(
      ([id, { unsent }]) => !unsent || !maySend(device, id),
    );
  const isSynced = (device: Device) => {
    const parts = device.app?.parts;
    const status = parts?.status.get();
    return (
      device.busy === 0 &&
      (status?.state === "synced" || (status?.state === "syncing" && isRefused(device))) &&
      !status.awaitingFirstSync &&
      status.pendingOperations === 0 &&
      status.pendingUploads === 0
    );
  };
  const sayStuck = (device: Device) => {
    const { app } = device;
    const status = app?.parts?.status.get();
    const kind =
      status?.state === "error" && status.pendingOperations + status.pendingUploads === 0
        ? STAYING_ERROR
        : app?.session.state.get().status !== "signed-in"
          ? "stuck signed out"
          : status && status.pendingUploads > 0 && status.pendingOperations === 0
            ? "stuck with a file"
            : "stuck";
    say(
      kind,
      `${device.name}: session ${app?.session.state.get().status}, ${JSON.stringify(app?.parts?.status.get() ?? "no workspace")}, busy ${device.busy}`,
    );
  };
  const comeTogether = async () => {
    if (await within(HEALED_MS, () => devices.every(isSynced))) return true;
    for (const device of devices) if (!isSynced(device)) sayStuck(device);
    return violations.every(({ kind }) => kind === STAYING_ERROR || kind === "a change waits");
  };
  // Without the app being started again: the person need not know that trick.
  if (!(await comeTogether())) return violations;

  // Text of a page that was closed goes up when the app starts, so that is given its chance; then
  // nothing may be left but what the server refuses.
  const unsent = (device: Device) =>
    (
      device.file(device.user).read("SELECT id FROM yjs_snapshots WHERE dirty = 1") as {
        id: string;
      }[]
    ).map(({ id }) => id);
  const sendable = (device: Device) => unsent(device).filter((id) => maySend(device, id));
  await within(QUIET_MS, () => devices.every((d) => sendable(d).length === 0));
  const waited = devices.flatMap((d) => sendable(d).map((id) => `${d.name} ${id}`));
  for (const device of devices) {
    await quitted(world, device);
  }
  await bringBack();
  if (!(await comeTogether())) return violations;
  await within(QUIET_MS, () => devices.every((d) => sendable(d).length === 0));
  for (const device of devices)
    for (const id of sendable(device)) say("text is never sent", `${device.name} ${id}`);
  if (waited.length > 0) say("text waits for a restart", waited.join(", "));
  await world.advance(3_000);

  checkRows(server, devices, say);
  checkOperations(server, devices, say);
  await checkTexts(world, server, devices, say);
  for (const device of devices) await quitted(world, device);
  await world.advance(LEAK_MS + 1);
  for (const device of devices) violations.push(...device.violations);
  for (const { owner, error } of world.unhandled)
    say("an error nobody waited for", `${owner}: ${(error as Error)?.stack ?? String(error)}`);
  for (const { owner, said } of world.caught) say("an error was caught", `${owner}: ${said}`);
  return violations;
}

async function quitted(world: World, device: Device) {
  let isDone = false;
  void device.quit().then(
    () => (isDone = true),
    () => (isDone = true),
  );
  if (!(await world.until(() => isDone, 120_000)))
    device.violations.push({ kind: "the app does not close", detail: device.name });
}

type Say = (kind: Kind, detail: string) => void;

const TABLES = [
  "documents",
  "threads",
  "attachments",
  "databases",
  "database_properties",
  "database_views",
  "access_scope_members",
];

// Every device has the rows its person may see, as the server has them, and no others.
function checkRows(server: SimulatedServer, devices: readonly Device[], say: Say) {
  for (const device of devices) {
    const wanted = server.rowsFor(device.user);
    const file = device.file(device.user);
    for (const table of TABLES) {
      const found = new Map(
        file.read(`SELECT * FROM ${table}`).map((row) => [String(row.id), row]),
      );
      for (const [key, json] of wanted) {
        if (!key.startsWith(`${table}/`)) continue;
        const id = key.slice(table.length + 1);
        const row = found.get(id);
        found.delete(id);
        if (!row) {
          say("a row is missing", `${device.name} ${key}`);
          continue;
        }
        for (const [column, value] of Object.entries(JSON.parse(json) as Record<string, unknown>))
          if ((row[column] ?? null) !== (value ?? null))
            say(
              "a row differs",
              `${device.name} ${key} ${column}: ${JSON.stringify(row[column])}, on the server ${JSON.stringify(value)}`,
            );
      }
      for (const id of found.keys()) say("a row is left over", `${device.name} ${table}/${id}`);
    }
  }
  const titles = [...server.ports.state.docs.values()].map(({ title }) => title);
  for (const title of new Set(titles))
    if (/^(?:page|row)-/.test(title) && titles.filter((other) => other === title).length > 1)
      say("something was made twice", title);
}

// Every change a device wrote down was answered once; a refusal was told once.
function checkOperations(server: SimulatedServer, devices: readonly Device[], say: Say) {
  for (const device of devices) {
    for (const [name, file] of device.files) {
      const told = JSON.parse(
        (file.read("SELECT value FROM lydie_meta WHERE key LIKE '%sync_rejected'")[0]
          ?.value as string) ?? "[]",
      ) as { operationId: string }[];
      for (const id of file.logged) {
        const outcome = server.ledger.get(id);
        if (!outcome) {
          say("a change was lost", `${name} ${id}`);
          continue;
        }
        const times = told.filter(({ operationId }) => operationId === id).length;
        if (times !== (outcome.status === "rejected" ? 1 : 0))
          say("a refusal is not told once", `${name} ${outcome.operation} ${id}: ${times} times`);
      }
      const uploads = file.read(
        "SELECT u.id, u.state, u.error, a.sha256 FROM attachment_uploads u JOIN attachments a ON a.id = u.id",
      ) as { id: string; state: string; error: string | null; sha256: string }[];
      for (const upload of uploads) {
        const isRefused = upload.state === "failed" && upload.error?.startsWith("rejected: ");
        if (upload.state === "uploaded" && !server.blobs.has(upload.sha256))
          say("a file was not sent", `${name} ${upload.id}`);
        if (isRefused && !told.some(({ operationId }) => operationId === upload.id))
          say("a refused file is not told", `${name} ${upload.id}`);
      }
    }
  }
}

const textIn = (updates: readonly Uint8Array[]) => {
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc.getXmlFragment("default").toString();
};
// A write the disk refused is tried again within ten seconds (src/collab/collab.ts, `writeFailed`).
const REFUSED_MS = 10_000 + SURVIVES_MS;

// The text of every page is the same everywhere, and has everything that was typed.
async function checkTexts(
  world: World,
  server: SimulatedServer,
  devices: readonly Device[],
  say: Say,
) {
  const onServer = new Map<string, string>();
  const textOf = (id: string) => {
    let text = onServer.get(id);
    if (text === undefined) onServer.set(id, (text = server.textOf(id)));
    return text;
  };
  for (const device of devices) {
    const { app } = device;
    const collab = app?.parts?.collab;
    if (!app || !collab) continue;
    for (const { id, deletedAt } of server.ports.state.docs.values()) {
      if (server.level(device.user, id) === "none" || deletedAt) continue;
      const doc = world.as(app.process, () => collab.open(id));
      // Text that may not be sent any more waits here, and the page says so.
      const isAtRest = () => {
        const { status, readOnly, unsent } = doc.state.get();
        return status === "synced" || (status === "syncing" && readOnly && unsent);
      };
      const isThere = await world.until(isAtRest, 60_000);
      const text = doc.ydoc.getXmlFragment("default").toString();
      if (!isThere)
        say("a page does not open", `${device.name} ${id}: ${JSON.stringify(doc.state.get())}`);
      else if (text !== textOf(id) && !doc.state.get().unsent)
        say("a page's text differs", `${device.name} ${id}\n  ${text}\n  ${textOf(id)}`);
      world.as(app.process, () => doc.release());
    }
  }
  await world.advance(2_000);
  for (const device of devices) {
    for (const typed of device.typed) {
      if (typed.gone !== null || textOf(typed.page).includes(typed.text)) continue;
      const killed = device.kills.get(typed.run);
      if (killed) {
        if (typed.at === null || killed.at - typed.at < SURVIVES_MS) continue;
        if (killed.refusedAt >= typed.at && killed.at - killed.refusedAt < REFUSED_MS) continue;
      }
      const kept = device
        .file(typed.user)
        .read(
          `SELECT state AS data FROM yjs_snapshots WHERE id = ? AND state IS NOT NULL
           UNION ALL SELECT data FROM yjs_updates WHERE doc_id = ?`,
          typed.page,
          typed.page,
        )
        .map(({ data }) => Uint8Array.fromBase64(data as string));
      if (textIn(kept).includes(typed.text)) continue;
      if (server.sawText(typed.page, typed.text)) continue;
      say(
        "typed text is lost",
        `${device.name} ${typed.text} on ${typed.page}, typed at ${typed.at}`,
      );
    }
  }
}
