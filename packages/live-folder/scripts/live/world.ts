import { uuid } from "@lydie/runtime";

import { Agent } from "./agent.ts";
import { WebEditor } from "./browser.ts";
import { Computer } from "./computer.ts";
import { addMember, api, newUser, newWorkspace, PASSWORD, readCloud } from "./core.ts";
import type { CloudPage, User } from "./core.ts";

export type World = {
  ada: User;
  bob: User;
  workspaceId: string;
  slug: string;
  // Two of Ada's, and one of Bob's.
  computers: Computer[];
  web: WebEditor | null;
  agent: Agent;
  tasks: string;
  projects: string;
  key: { note: string; project: string };
  cloud(user?: User): Promise<Map<string, CloudPage>>;
  close(): Promise<void>;
};

export const paragraphs = (name: string) =>
  [
    `${name}p0 first words of the page.`,
    `${name}p1 a shared line that several change.`,
    `- ${name}p2 one item\n- ${name}p3 another item`,
    `> ${name}p4 something quoted`,
    `${name}p5 words in the middle, with **bold** ones.`,
    `${name}p6 the last paragraph.`,
  ].join("\n\n") + "\n";

type Sent = { id: string; operation: string; input: Record<string, unknown> };

// As the app sends what it did: the operation log.
export async function upload(user: User, workspaceId: string, operations: Sent[]): Promise<void> {
  for (let i = 0; i < operations.length; i += 100) {
    const { results } = await api<{ results: { status: string; error?: unknown }[] }>(
      user.token,
      "/v1/sync/upload",
      {
        operations: operations.slice(i, i + 100).map((entry) => ({
          ...entry,
          actor: { type: "user", id: user.id },
          workspaceId,
          createdAt: new Date().toISOString(),
          version: "2026-11-12",
        })),
      },
    );
    const refused = results.find((r) => r.status !== "applied");
    if (refused) throw new Error(`not applied: ${JSON.stringify(refused)}`);
  }
}

// LIVE_SEED: a command that makes a workspace for `--email` and prints `{ workspace: { id } }`, for pages
// like someone's own among the made ones.
async function firstWorkspace(owner: User): Promise<{ id: string; slug: string }> {
  const command = process.env.LIVE_SEED;
  if (!command) return newWorkspace(owner, "Live folder");
  const words = [...command.split(" "), "--email", owner.email, "--password", PASSWORD];
  const { workspace } = JSON.parse(await Bun.$`${words}`.text()) as { workspace: { id: string } };
  const { workspaces } = await api<{ workspaces: { id: string; slug: string }[] }>(
    owner.token,
    "/v1/workspaces",
  );
  return workspaces.find((w) => w.id === workspace.id)!;
}

export async function newWorld(options: {
  pages: number;
  computers?: number;
  web?: boolean;
}): Promise<World> {
  const ada = await newUser("ada");
  const bob = await newUser("bob");
  const { id: workspaceId, slug } = await firstWorkspace(ada);
  await addMember(ada, workspaceId, bob);

  const operations: Sent[] = [];
  const add = (operation: string, input: Record<string, unknown>) =>
    void operations.push({ id: uuid(), operation, input });
  const folders: string[] = [];
  const count = options.pages - (await readCloud(ada, workspaceId)).size - 42;
  for (let i = 0; i < count; i++) {
    const id = uuid();
    const isFolder = i % 20 === 0;
    const parentId = isFolder ? null : folders.at(-1)!;
    if (isFolder) folders.push(id);
    const title = isFolder ? `Folder ${i / 20}` : `Note ${i}`;
    const properties = i % 3 ? {} : { status: "open", tags: ["a", `t${i % 7}`] };
    const markdown = paragraphs(`n${i}`);
    add("doc.create", { workspaceId, id, parentId, title, markdown, properties });
  }
  await upload(ada, workspaceId, operations);

  const database = async (title: string) => {
    const { database: made } = await api<{ database: { id: string } }>(ada.token, "/v1/databases", {
      workspaceId,
      title,
    });
    return made.id;
  };
  const property = async (databaseId: string, input: Record<string, unknown>) =>
    (await api<{ key: string }>(ada.token, `/v1/databases/${databaseId}/properties`, input)).key;
  const [projects, tasks] = [await database("Live projects"), await database("Live tasks")];
  const note = await property(tasks, { name: "Words", type: "text" });
  await property(tasks, { name: "Number", type: "uniqueId", config: { prefix: "T" } });
  const project = await property(tasks, {
    name: "Project",
    type: "relation",
    config: { relation: { databaseId: projects, twoWay: false, limit: "many" } },
  });
  const rows: Sent[] = [];
  const projectIds = Array.from({ length: 10 }, () => uuid());
  for (const [i, id] of projectIds.entries()) {
    const input = { workspaceId, id, parentId: projects, title: `Project ${i}` };
    rows.push({ id: uuid(), operation: "doc.create", input });
  }
  for (let i = 0; i < 30; i++) {
    const properties = { [note]: `start${i}`, [project]: [projectIds[i % 10]!] };
    const markdown = paragraphs(`r${i}`);
    const input = {
      workspaceId,
      id: uuid(),
      parentId: tasks,
      title: `Task ${i}`,
      properties,
      markdown,
    };
    rows.push({ id: uuid(), operation: "doc.create", input });
  }
  await upload(ada, workspaceId, rows);

  const agent = await Agent.connect(ada, workspaceId);
  const computers = [ada, ada, bob]
    .slice(0, options.computers ?? 3)
    .map((user, i) => new Computer("abc"[i]!, user, workspaceId));
  await Promise.all(computers.map((c) => c.start()));
  const web = options.web ? await WebEditor.open(ada, slug) : null;
  return {
    ada,
    bob,
    workspaceId,
    slug,
    computers,
    web,
    agent,
    tasks,
    projects,
    key: { note, project },
    cloud: (user = ada) => readCloud(user, workspaceId),
    async close() {
      await web?.close();
      await Promise.all(computers.map((c) => c.remove()));
    },
  };
}
