// What the scripts here ask of a running hosted core (LYDIE_API_URL).
export const API = process.env.LYDIE_API_URL ?? "http://localhost:4100";

export type User = { id: string; email: string; token: string };
export type CloudPage = {
  id: string;
  title: string;
  parentId: string | null;
  deletedAt: string | null;
  sortKey: string;
  properties: Record<string, unknown>;
  markdown: string;
};

export async function api<T>(token: string, path: string, body?: unknown, method?: string) {
  const response = await fetch(API + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method ?? ""} ${path}: ${response.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export const PASSWORD = "password1234";

export async function newUser(name: string): Promise<User> {
  const email = `${name}-${Date.now().toString(36)}@test.example.com`;
  const body = JSON.stringify({ email, password: PASSWORD, name });
  const headers = { "content-type": "application/json" };
  const response = await fetch(`${API}/dev/users`, { method: "POST", headers, body });
  const { user, token } = (await response.json()) as { user: { id: string }; token: string };
  return { id: user.id, email, token };
}

export async function newWorkspace(owner: User, name: string) {
  const { id, slug } = await api<{ id: string; slug: string }>(owner.token, "/v1/workspaces", {
    name,
  });
  return { id, slug };
}

export async function addMember(owner: User, workspaceId: string, user: User): Promise<void> {
  await api(owner.token, `/v1/workspaces/${workspaceId}/invitations`, {
    email: user.email,
    role: "member",
  });
  const mail = await fetch(`${API}/dev/outbox?to=${encodeURIComponent(user.email)}`);
  const { messages } = (await mail.json()) as { messages: { data: { token?: string } }[] };
  const token = messages.find((m) => m.data.token)!.data.token;
  await api(user.token, "/v1/invitations/accept", { token });
}

export async function readBodies(user: User, ids: readonly string[]) {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { bodies } = await api<{ bodies: { id: string; markdown: string }[] }>(
      user.token,
      "/v1/documents/bodies",
      { ids: ids.slice(i, i + 200) },
    );
    for (const { id, markdown } of bodies) out.set(id, markdown);
  }
  return out;
}

export async function readCloud(user: User, workspaceId: string): Promise<Map<string, CloudPage>> {
  const { entries } = await api<{ entries: Omit<CloudPage, "markdown">[] }>(
    user.token,
    `/v1/workspaces/${workspaceId}/tree?includeDeleted=true`,
  );
  const bodies = await readBodies(
    user,
    entries.map((e) => e.id),
  );
  return new Map(entries.map((e) => [e.id, { ...e, markdown: bodies.get(e.id) ?? "" }]));
}
