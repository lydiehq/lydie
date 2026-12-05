// Where a workspace's chats are kept: one JSON file per chat in a directory of the person's data
// folder. Chats are not pages: they are not in the workspace's folder, its database or its sync.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ChatMessage } from "./service.ts";

export type ChatRecord = {
  id: string;
  title: string;
  // The agent it last ran with.
  agentId: string;
  createdAt: number;
  updatedAt: number;
  // What was chosen for it of what its agent offers (`ChatOption.id` → value).
  options: Record<string, string>;
  messages: ChatMessage[];
};

export type ChatStore = {
  list(): Promise<ChatRecord[]>;
  write(record: ChatRecord): Promise<void>;
  remove(id: string): Promise<void>;
};

const FILE = /^[0-9a-f-]{36}\.json$/i;

function parse(text: string): ChatRecord | null {
  try {
    const value = JSON.parse(text) as Partial<ChatRecord>;
    if (typeof value.id !== "string" || !Array.isArray(value.messages)) return null;
    return {
      id: value.id,
      title: typeof value.title === "string" ? value.title : "",
      agentId: typeof value.agentId === "string" ? value.agentId : "",
      createdAt: Number(value.createdAt) || 0,
      updatedAt: Number(value.updatedAt) || 0,
      options: Object.fromEntries(
        Object.entries(value.options ?? {}).filter((entry) => typeof entry[1] === "string"),
      ),
      messages: value.messages.filter(
        (m): m is ChatMessage =>
          !!m &&
          typeof m.id === "string" &&
          typeof m.text === "string" &&
          (m.role === "user" || m.role === "agent"),
      ),
    };
  } catch {
    return null;
  }
}

export function createFileChatStore(dir: string): ChatStore {
  // Writes of one chat land in order (a turn saves several times).
  const writing = new Map<string, Promise<void>>();
  return {
    async list() {
      const names = await readdir(dir).catch(() => [] as string[]);
      const records = await Promise.all(
        names
          .filter((name) => FILE.test(name))
          .map(async (name) => parse(await readFile(join(dir, name), "utf8").catch(() => ""))),
      );
      // A file that cannot be read is left alone, not listed.
      return records.filter((r): r is ChatRecord => r !== null);
    },
    write(record) {
      const file = join(dir, `${record.id}.json`);
      const data = JSON.stringify(record);
      const next = (writing.get(record.id) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          await mkdir(dir, { recursive: true });
          await writeFile(`${file}.tmp`, data, { mode: 0o600 });
          await rename(`${file}.tmp`, file);
        });
      writing.set(record.id, next);
      return next;
    },
    async remove(id) {
      await writing.get(id)?.catch(() => {});
      writing.delete(id);
      await rm(join(dir, `${id}.json`), { force: true });
    },
  };
}
