import { cleanup } from "./device.ts";
import { idOf, join, page, settle } from "./devices.ts";
import type { Device } from "./devices.ts";
import { MemoryCloud } from "./memory-cloud.ts";

const ACTIONS = [
  "append",
  "append",
  "word",
  "word",
  "twoPlaces",
  "sharedLine",
  "sharedLine",
  "create",
  "move",
  "delete",
  "web",
  "web",
  "web",
  "webRename",
  "webTrash",
  "webRestore",
  "view",
  "take",
  "give",
  "give",
  "toggle",
  "toggle",
  "toggle",
  "restart",
  "kill",
  "pause",
] as const;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEXT = "top words\n\na shared line\n\n- item one\n- item two\n\nlast words\n";
const withEnd = (text: string, token: string) => `${text}\n${token}\n`;
const withWord = (text: string, at: string, token: string) =>
  text.replace(new RegExp(`^(.*\\b${at}\\b.*)$`, "m"), `$1 ${token}`);
const PLACES = ["top", "one", "two", "last"];

export async function fuzz(
  seed: number,
  steps: number,
  log = false,
): Promise<{ problems: string[]; copies: number }> {
  const random = rng(seed);
  const cloud = new MemoryCloud();
  for (const title of ["One", "Two", "Three", "Four"]) {
    const [id, made] = page(title, TEXT);
    cloud.pages.set(id, title === "Four" ? { ...made, parent: idOf("Three") } : made);
  }
  const devices: Device[] = [];
  const problems: string[] = [];
  const tokens = new Set<string>();
  const online = new Set<Device>();
  try {
    for (const name of ["a", "b", "c"]) devices.push(await join(cloud, name));
    for (const d of devices) online.add(d);
    await settle(...devices);
    for (let i = 0; i < steps; i++) {
      const d = devices[Math.floor(random() * 3)]!;
      const action = ACTIONS[Math.floor(random() * ACTIONS.length)]!;
      const [r1, r2] = [random(), random()];
      const token = `tok${seed}x${i}`;
      const ids = [...cloud.pages.keys()];
      const id = ids[Math.floor(r1 * Math.min(ids.length, 6))]!;
      const at = PLACES[Math.floor(r2 * PLACES.length)]!;
      const key = d.vault.bridge.pathOf(id);
      const path = key?.endsWith(".md") && !key.startsWith(".trash/") ? key : null;
      if (log) console.log(i, action, d.name, online.has(d), path, cloud.pages.get(id)!.title);
      const edited = async (change: (text: string) => string) => {
        if (!path) return;
        const isDone = await d.edit(path, (text) => change(text));
        if (isDone && (await d.files.readText(path))?.includes(token)) tokens.add(token);
      };
      switch (action) {
        case "append":
          await edited((text) => withEnd(text, token));
          break;
        case "word":
          await edited((text) => withWord(text, at, token));
          break;
        case "twoPlaces":
          await edited((text) => withEnd(withWord(text, "top", `${token}a`), token));
          break;
        case "sharedLine":
          await edited((text) => text.replace("shared", `shared ${token}`));
          break;
        case "create":
          await d.files.write(`${r2 < 0.5 ? "" : "Three/"}Made ${token}.md`, `${token}\n`);
          tokens.add(token);
          break;
        case "move":
          if (path) await d.files.move(path, `${r2 < 0.5 ? "" : "Three/"}Named ${token}.md`);
          break;
        case "delete": {
          if (!path || r2 > 0.4) break;
          const text = (await d.files.readText(path)) ?? "";
          // A page with pages under it stays when its file is deleted, without its text.
          const hasFolder = (await d.files.stat(path.slice(0, -3)))?.kind === "dir";
          for (const t of tokens) {
            const isOnlyHere = !cloud.pages.get(id)!.body.includes(t);
            if (text.includes(t) && (isOnlyHere || hasFolder)) tokens.delete(t);
          }
          await d.files.remove(path);
          break;
        }
        case "web":
          if (cloud.pages.get(id)!.trashed) break;
          cloud.write(id, (p) => ({ ...p, body: withWord(p.body, at, token) }));
          if (cloud.pages.get(id)!.body.includes(token)) tokens.add(token);
          break;
        case "webRename":
          cloud.write(id, (p) => ({ ...p, title: `Called ${token}` }));
          break;
        case "webTrash":
          if (r2 < 0.5) cloud.write(id, (p) => ({ ...p, trashed: true }));
          break;
        case "webRestore":
          cloud.write(id, (p) => ({ ...p, trashed: false }));
          break;
        case "view":
          cloud.setLevel("c", id, "view");
          break;
        case "take":
          cloud.setLevel("c", id, "none");
          break;
        case "give":
          for (const other of ids) cloud.setLevel("c", other, "edit");
          break;
        case "toggle":
          if (online.delete(d)) d.pages.disconnect();
          else {
            online.add(d);
            d.pages.connect();
          }
          break;
        case "restart":
        case "kill":
          await d.stop({ killed: action === "kill" });
          await d.start();
          online.add(d);
          break;
        case "pause":
          await new Promise((resolve) => setTimeout(resolve, r2 * 60));
          break;
      }
    }
    for (const d of devices) d.pages.connect();
    await settle(...devices);
    for (const id of cloud.pages.keys()) cloud.setLevel("c", id, "edit");
    await settle(...devices);
    problems.push(...(await check(cloud, devices, tokens)));
  } catch (error) {
    problems.push(`stopped: ${error instanceof Error ? error.stack : String(error)}`);
  } finally {
    if (log && problems.length) for (const d of devices) console.log(d.name, await d.folder());
    for (const d of devices) await d.stop().catch(() => {});
    cleanup();
  }
  return { problems, copies: devices.reduce((n, d) => n + d.told.conflicts.length, 0) };
}

async function check(cloud: MemoryCloud, devices: Device[], tokens: Set<string>) {
  const problems: string[] = [];
  const folders = await Promise.all(devices.map((d) => d.folder()));
  // The trash is each computer's own, and so is a copy of an edit to a page it may only read.
  const isOwn = (path: string, folder: Record<string, string>) => {
    if (path.startsWith(".trash/")) return true;
    const id = /^id: (.*)$/m.exec(folder[path] ?? "")?.[1];
    return path.includes(".conflict-") && !cloud.pages.has(id ?? "");
  };
  for (const [i, folder] of folders.entries()) {
    const { name, told } = devices[i]!;
    for (const path of new Set([...Object.keys(folders[0]!), ...Object.keys(folder)])) {
      if (isOwn(path, folder) && isOwn(path, folders[0]!)) continue;
      if (folder[path] === folders[0]![path]) continue;
      problems.push(
        `${path}: a ${JSON.stringify(folders[0]![path])}, ${name} ${JSON.stringify(folder[path])}`,
      );
    }
    const files = Object.entries(folder).filter(([path]) => !path.startsWith(".trash/"));
    for (const [id, p] of cloud.pages) {
      if (p.trashed) continue;
      const own = files.filter(([, text]) => text.includes(`id: ${id}\n`));
      if (own.length !== 1) problems.push(`${name} has ${own.length} files for ${p.title}`);
      else if (!own[0]![1].endsWith(`---\n${p.body}`))
        problems.push(`${name}: ${own[0]![0]} is not ${p.title}`);
    }
    // What a process still says as it is killed is nothing anyone hears.
    for (const error of told.errors.filter((e) => !/killed|is not open/.test(String(e))))
      problems.push(`${name} said ${String(error)}`);
  }
  const all = [
    ...folders.flatMap((f) => Object.values(f)),
    ...[...cloud.pages.values()].map((p) => p.body),
  ];
  for (const token of tokens) {
    if (!all.some((text) => text.includes(token))) problems.push(`lost ${token}`);
    for (const p of cloud.pages.values()) {
      if (p.body.split(new RegExp(`\\b${token}\\b`)).length > 2)
        problems.push(`${token} twice in ${p.title}`);
    }
  }
  return problems;
}
