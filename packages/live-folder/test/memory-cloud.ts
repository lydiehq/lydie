import { merge3 } from "@lydie/markdown";

import type { Page, PageEdit, Pages, PagesEvent, Place } from "../src/index.ts";
import { mergeDefinition, stableJson } from "../src/text.ts";

type Level = "view" | "comment" | "edit" | "full" | "none";
type Step =
  | { kind: "create"; id: string; page: Page }
  | { kind: "edit"; id: string; change: PageEdit }
  | { kind: "place"; id: string; change: Partial<Place> };
type Sent = Step & { operation: string };
type Answer = "applied" | "refused" | "conflict";

// What a device keeps on its disk.
type Refused = Map<string, { isNew: boolean; text: string }>;
export type Storage = {
  values: Map<string, string>;
  queue: Sent[];
  pages: Map<string, Page>;
  // Answers the peer has not stored yet.
  refused: Refused;
};
export const newStorage = (): Storage => ({
  values: new Map(),
  queue: [],
  pages: new Map(),
  refused: new Map(),
});

let operations = 0;

function changed(page: Page, step: Step): Page {
  if (step.kind === "create") return step.page;
  if (step.kind === "place") return { ...page, ...step.change };
  const { title, properties, body, database } = step.change;
  const next = { ...page };
  if (title !== undefined) next.title = title;
  if (properties) {
    next.properties = { ...page.properties, ...properties.set };
    for (const key of properties.unset) delete next.properties[key];
  }
  if (body) next.body = body.to;
  if (database) {
    next.database = database.to && mergeDefinition(database.from, database.to, page.database);
  }
  return next;
}

// The hosted workspace as a folder peer sees it: it takes operations once, merges a body with what was
// written since its base, refuses what someone may not do, and writes Markdown its own way.
export class MemoryCloud {
  readonly pages = new Map<string, Page>();
  private readonly levels = new Map<string, Level>();
  private readonly answers = new Map<string, Answer>();
  private readonly devices = new Set<MemoryPages>();

  setLevel(user: string, id: string, level: Level): void {
    this.levels.set(`${user}:${id}`, level);
    this.tell();
  }

  levelOf(user: string, id: string): Level {
    return this.levels.get(`${user}:${id}`) ?? "full";
  }

  join(device: MemoryPages): () => void {
    this.devices.add(device);
    return () => this.devices.delete(device);
  }

  // Someone in the app.
  write(id: string, change: (page: Page) => Page): void {
    this.pages.set(id, change(this.pages.get(id)!));
    this.tell();
  }

  // How many changes devices sent.
  get answered(): number {
    return this.answers.size;
  }

  apply(user: string, step: Sent): Answer {
    const before = this.answers.get(step.operation);
    if (before) return before;
    const answer = this.decide(user, step);
    this.answers.set(step.operation, answer);
    this.tell();
    return answer;
  }

  private decide(user: string, step: Step): Answer {
    const { id } = step;
    const page = this.pages.get(id);
    if (step.kind === "create") {
      const parent = step.page.parent === null ? null : this.pages.get(step.page.parent);
      if (page || parent === undefined || parent?.trashed) return "refused";
      this.pages.set(id, { ...step.page, body: asStored(step.page.body) });
      return "applied";
    }
    const level = this.levelOf(user, id);
    if (!page || (level !== "edit" && level !== "full")) return "refused";
    if (step.kind === "edit") {
      if (page.trashed) return "refused";
      const next = changed(page, step);
      const { body } = step.change;
      if (body) {
        const merged = merge3(body.from, page.body, body.to);
        if (!merged.clean) return "conflict";
        next.body = asStored(merged.text);
      }
      this.pages.set(id, next);
      return "applied";
    }
    this.pages.set(id, changed(page, step));
    const { trashed } = step.change;
    if (trashed === true) {
      for (const [child, at] of this.pages) {
        if (this.isUnder(child, id)) this.pages.set(child, { ...at, trashed });
      }
    }
    return "applied";
  }

  private isUnder(id: string, above: string): boolean {
    const seen = new Set<string>();
    for (let at = this.pages.get(id)?.parent ?? null; at !== null && !seen.has(at);) {
      if (at === above) return true;
      seen.add(at);
      at = this.pages.get(at)?.parent ?? null;
    }
    return false;
  }

  private tell(): void {
    for (const device of this.devices) device.pullSoon();
  }
}

const asStored = (body: string) => (body === "" || body.endsWith("\n") ? body : `${body}\n`);

export class MemoryPages implements Pages {
  private pages: Map<string, Page>;
  private steps: Sent[] = [];
  private unsaved = new Map<string, string | null>();
  private readonly values: Map<string, string>;
  private readonly listeners = new Set<(event: PagesEvent) => void>();
  private levels = new Map<string, Level>();
  private leave: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isAlive = true;
  private settled = new Set<string>();
  private handed = new Set<string>();

  constructor(
    private readonly cloud: MemoryCloud,
    private readonly user: string,
    private readonly storage: Storage,
  ) {
    this.pages = new Map(storage.pages);
    this.values = new Map(storage.values);
    for (const id of this.pages.keys()) this.levels.set(id, "full");
  }

  connect(): void {
    this.leave ??= this.cloud.join(this);
    this.pullSoon();
  }

  disconnect(): void {
    this.leave?.();
    this.leave = null;
  }

  kill(): void {
    this.isAlive = false;
    this.disconnect();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  get idle(): boolean {
    return !this.timer && !(this.leave && this.storage.queue.length);
  }

  pullSoon(): void {
    if (!this.isAlive) return;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.sync();
    }, 1);
  }

  private sync(): void {
    if (!this.leave || this.steps.length) return;
    const next = this.storage.queue[0];
    if (next) {
      const answer = this.cloud.apply(this.user, next);
      this.storage.queue.shift();
      this.settled.add(next.id);
      if (answer !== "applied" && next.kind !== "place") {
        const text = next.kind === "create" ? next.page.body : (next.change.body?.to ?? "");
        const isNew = next.kind === "create" || this.storage.refused.get(next.id)?.isNew === true;
        this.storage.refused.set(next.id, { isNew, text });
      }
      this.pullSoon();
    }
    if (!this.storage.queue.length) this.pull();
  }

  private pull(): void {
    const [pages, levels] = [this.pages, this.levels];
    [this.pages, this.levels] = [new Map(), new Map()];
    const ids = new Set<string>();
    const moved = new Set<string>();
    for (const [id, page] of this.cloud.pages) {
      const level = this.cloud.levelOf(this.user, id);
      if (level === "none") continue;
      const was = pages.get(id);
      const isSame = was && stableJson(was) === stableJson(page);
      this.pages.set(id, isSame ? was : page);
      this.levels.set(id, level);
      if (!isSame || this.settled.delete(id)) ids.add(id);
      if (levels.has(id) && levels.get(id) !== level) moved.add(id);
    }
    this.settled.clear();
    this.storage.pages = new Map(this.pages);
    const gone = [...pages.keys()].filter((id) => !this.pages.has(id) && levels.has(id));
    if (ids.size) this.emit({ type: "changed", ids });
    if (moved.size) this.emit({ type: "level", ids: moved });
    if (gone.length) this.emit({ type: "gone", ids: gone });
    for (const [id, refusal] of this.storage.refused) {
      if (this.handed.has(id) || !this.listeners.size) continue;
      this.handed.add(id);
      this.emit({ type: "refused", id, ...refusal });
    }
  }

  ids() {
    return this.pages.keys();
  }
  has(id: string) {
    return this.pages.has(id);
  }
  knows(id: string) {
    return this.pages.has(id);
  }
  get(id: string) {
    return this.pages.get(id) ?? null;
  }
  awaits(id: string) {
    return (
      this.settled.has(id) || this.storage.queue.some((s) => s.id === id && s.kind !== "place")
    );
  }
  isReady() {
    return true;
  }
  async whenComplete() {}
  level(id: string) {
    const level = this.levels.get(id);
    return !level || level === "none" ? null : level;
  }
  mayPlace(id: string) {
    const level = this.level(id);
    return this.has(id) && level !== "view" && level !== "comment";
  }
  mayWrite(id: string) {
    return this.mayPlace(id) && !this.pages.get(id)!.trashed;
  }
  mayAddTo(parent: string | null) {
    return parent === null || this.mayWrite(parent);
  }
  keepsReaders() {
    return true;
  }

  private add(step: Step): void {
    this.steps.push({ ...step, operation: `op${operations++}` });
    this.pages.set(step.id, changed(this.pages.get(step.id)!, step));
  }
  create(id: string, page: Page) {
    this.add({ kind: "create", id, page });
  }
  edit(id: string, change: PageEdit) {
    this.add({ kind: "edit", id, change });
  }
  place(id: string, change: Partial<Place>) {
    this.add({ kind: "place", id, change });
  }

  keep(key: string, value: string | null) {
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    this.unsaved.set(key, value);
  }
  kept(prefix: string) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)));
  }

  // Like a database's write: later, and all of it or nothing.
  async save(): Promise<void> {
    await Promise.resolve();
    if (!this.isAlive) throw new Error("killed");
    const { storage } = this;
    for (const [key, value] of this.unsaved) {
      if (value === null) storage.values.delete(key);
      else storage.values.set(key, value);
    }
    if (this.steps.length) {
      storage.queue.push(...this.steps);
      storage.pages = new Map(this.pages);
    }
    this.unsaved.clear();
    for (const id of this.handed) storage.refused.delete(id);
    this.handed.clear();
    this.steps = [];
    this.pullSoon();
  }

  subscribe(listener: (event: PagesEvent) => void) {
    this.listeners.add(listener);
    this.pullSoon();
    return () => this.listeners.delete(listener);
  }
  private emit(event: PagesEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
