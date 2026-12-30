import { Hocuspocus } from "@hocuspocus/server";
// The hosted service as the client knows it, and no more (README.md, "What is assumed"). Operations run
// again through the public runtime on its memory store; page text is a real Hocuspocus; the download is
// one bucket of rows for each person, in PowerSync's own protocol.
import { isLydieError } from "@lydie/contract";
import type { Document } from "@lydie/contract";
import { createRuntime } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import * as Y from "yjs";

import type { AppliedOperation, ErrorBody } from "../src/types.ts";
import type {
  HttpAnswer,
  HttpRequest,
  LinePeer,
  Service,
  SocketHandler,
  SocketPeer,
  StreamAnswer,
} from "./network.ts";
import type { Process, World } from "./world.ts";

export type Level = "none" | "view" | "comment" | "edit" | "full";
export type Outcome = { status: "applied" | "rejected"; error?: ErrorBody };
type Space = { teamspaceId: string | null; privateOwnerId: string | null };
type Row = Record<string, unknown>;
// "table/id" to the row's columns, as they are sent.
export type Rows = Map<string, string>;

export const WORKSPACE = "01970000-0000-7000-8000-000000000001";
const TEAMSPACE = "01970000-0000-7000-8000-000000000002";
export const PASSWORD = "password1234";
const RANK: Level[] = ["none", "view", "comment", "edit", "full"];
const atLeast = (level: Level, wanted: Level) => RANK.indexOf(level) >= RANK.indexOf(wanted);

type Bucket = {
  user: string;
  // What each row was when it was last sent, and every change since the beginning.
  sent: Rows;
  log: {
    op_id: string;
    op: "PUT" | "REMOVE";
    type: string;
    id: string;
    data?: string;
    checksum: number;
  }[];
  checksum: number;
  // The last write checkpoint asked for, and at which of the server's changes.
  checkpoint: { id: number; at: number };
  // The last one whose changes are in the rows.
  confirmed: number;
  streams: Set<Download>;
};
type Download = { peer: LinePeer; client: string; after: number; told: string };

class Refused extends Error {
  constructor(readonly reason: string) {
    super("");
  }
}

// `POWERSYNC_TOKEN_TTL_SECONDS` of the core.
const SYNC_TOKEN_MS = 5 * 60_000;

export class SimulatedServer implements Service {
  readonly process: Process = { name: "server", alive: true, skew: 0 };
  readonly ports = createMemoryPorts();
  // What became of every operation, by its id, in the order they came.
  readonly ledger = new Map<string, Outcome & { user: string; operation: string }>();
  readonly sessions = new Map<string, string>();
  readonly blobs = new Set<string>();
  readonly texts = new Map<string, Uint8Array>();
  private readonly seenTexts = new Map<string, string>();
  // The level someone was given on one page, over what its place says.
  private readonly grants = new Map<string, Level>();
  private readonly spaces = new Map<string, Space>();
  private readonly buckets = new Map<string, Bucket>();
  private readonly runtimes = new Map<string, Runtime>();
  private collab = this.startCollab();
  private readonly sockets = new Set<{ peer: SocketPeer; closed(): void }>();
  private changes = 0;
  private published = 0;
  private tokens = 0;
  // Until when each token for the download is good.
  private readonly syncTokens = new Map<string, number>();
  private publishing = false;
  isUp = true;

  constructor(
    private readonly world: World,
    readonly users: readonly string[],
  ) {
    const at = new Date().toISOString();
    this.ports.state.workspaces.set(WORKSPACE, {
      id: WORKSPACE,
      name: "Workspace",
      createdAt: at,
      updatedAt: at,
    } as never);
    for (const user of users)
      this.buckets.set(user, {
        user,
        sent: new Map(),
        log: [],
        checksum: 0,
        checkpoint: { id: 0, at: 0 },
        confirmed: 0,
        streams: new Set(),
      });
    this.publishNow();
  }

  // MARK: who may do what

  private spaceOf(doc: Document): Space {
    const parent = doc.parentId ? this.ports.state.docs.get(doc.parentId) : undefined;
    if (parent) return this.spaceOf(parent);
    return this.spaces.get(doc.id) ?? { teamspaceId: TEAMSPACE, privateOwnerId: null };
  }
  level(user: string, documentId: string): Level {
    const doc = this.ports.state.docs.get(documentId);
    if (!doc) return "none";
    const grant = this.grants.get(`${user} ${documentId}`);
    if (grant) return grant;
    const { privateOwnerId } = this.spaceOf(doc);
    return privateOwnerId === null ? "edit" : privateOwnerId === user ? "full" : "none";
  }
  grant(user: string, documentId: string, level: Level): void {
    if (!this.ports.state.docs.has(documentId)) return;
    if (this.spaceOf(this.ports.state.docs.get(documentId)!).privateOwnerId === user) return;
    this.grants.set(`${user} ${documentId}`, level);
    this.changed();
  }

  private refusal(user: string, { operation, input }: AppliedOperation): ErrorBody | null {
    const { docs, threads, attachments } = this.ports.state;
    const given = input as Record<string, unknown>;
    const named = new Set<string>();
    for (const key of ["id", "documentId", "databaseId", "parentId", "threadId"]) {
      const id = given[key];
      if (typeof id !== "string") continue;
      const about = threads.get(id)?.documentId ?? attachments.get(id)?.documentId ?? id;
      if (docs.has(about)) named.add(about);
    }
    const wanted: Level = operation.startsWith("thread.")
      ? "comment"
      : operation.startsWith("favorite.")
        ? "view"
        : "edit";
    for (const id of named)
      if (!atLeast(this.level(user, id), wanted))
        return { code: "forbidden", message: `${operation} needs ${wanted} access` };
    return null;
  }

  // MARK: operations

  private async apply(user: string, entry: AppliedOperation): Promise<Outcome> {
    const refused = this.refusal(user, entry);
    if (refused) return { status: "rejected", error: refused };
    let runtime = this.runtimes.get(user);
    if (!runtime) {
      runtime = createRuntime({ ...this.ports, actor: { type: "user", id: user } });
      this.runtimes.set(user, runtime);
    }
    const { docs } = this.ports.state;
    const input = entry.input as { id?: string; teamspaceId?: string | null };
    const before = input.id && docs.get(input.id);
    const stood = before ? this.spaceOf(before) : null;
    try {
      await runtime.execute(entry.operation as "doc.create", entry.input as never, {
        replay: true,
        history: false,
      });
    } catch (error) {
      const code = isLydieError(error) ? error.code : "internal";
      return { status: "rejected", error: { code, message: (error as Error).message } };
    }
    if (entry.operation === "doc.create" && input.id)
      this.spaces.set(input.id, {
        teamspaceId: input.teamspaceId === null ? null : TEAMSPACE,
        privateOwnerId: input.teamspaceId === null ? user : null,
      });
    // Taken to the top of the workspace, a page stays in the space it was in.
    const after = input.id && this.ports.state.docs.get(input.id);
    if (after && stood && after.parentId === null) this.spaces.set(after.id, stood);
    return { status: "applied" };
  }

  // MARK: what each person sees

  rowsFor(user: string): Rows {
    const { state } = this.ports;
    const rows: Rows = new Map();
    const put = (table: string, id: string, row: Row) =>
      rows.set(`${table}/${id}`, JSON.stringify(row));
    const at = "2027-01-01T00:00:00.000Z";
    put("workspaces", WORKSPACE, { name: "Workspace", created_at: at, updated_at: at });
    for (const member of this.users)
      put("workspace_members", `m-${member}`, {
        workspace_id: WORKSPACE,
        user_id: member,
        role: "member",
        user_name: member,
        created_at: at,
        updated_at: at,
      });
    const seen = new Set<string>();
    for (const doc of state.docs.values()) {
      const level = this.level(user, doc.id);
      if (level === "none") continue;
      seen.add(doc.id);
      const space = this.spaceOf(doc);
      const scope = this.grants.has(`${user} ${doc.id}`)
        ? `page:${doc.id}`
        : space.privateOwnerId
          ? `private:${space.privateOwnerId}`
          : "shared";
      put("access_scope_members", `${scope}:${user}`, {
        scope_id: scope,
        workspace_id: WORKSPACE,
        level,
      });
      put("documents", doc.id, {
        workspace_id: doc.workspaceId,
        parent_id: doc.parentId,
        title: doc.title,
        sort_key: doc.sortKey,
        properties: JSON.stringify(doc.properties),
        created_at: doc.createdAt,
        updated_at: doc.updatedAt,
        deleted_at: doc.deletedAt,
        created_by: doc.createdBy ?? null,
        updated_by: doc.updatedBy ?? null,
        teamspace_id: space.teamspaceId,
        private_owner_id: space.privateOwnerId,
        restricted: 0,
        scope_id: scope,
      });
    }
    const audit = (row: {
      createdAt: string;
      updatedAt: string;
      deletedAt?: string | null;
      createdBy?: string | null;
      updatedBy?: string | null;
    }) => ({
      created_at: row.createdAt,
      updated_at: row.updatedAt,
      deleted_at: row.deletedAt ?? null,
      created_by: row.createdBy ?? null,
      updated_by: row.updatedBy ?? null,
    });
    for (const t of state.threads.values())
      if (seen.has(t.documentId))
        put("threads", t.id, {
          workspace_id: t.workspaceId,
          document_id: t.documentId,
          parent_id: t.parentId,
          kind: t.kind,
          body: t.deletedAt ? null : t.body,
          quote: t.anchor?.quote ?? null,
          quote_prefix: t.anchor?.prefix ?? null,
          quote_suffix: t.anchor?.suffix ?? null,
          resolved_at: t.resolvedAt,
          resolved_by: t.resolvedBy,
          session_id: t.sessionId,
          ...audit(t),
        });
    for (const a of state.attachments.values())
      if (a.documentId === null || seen.has(a.documentId))
        put("attachments", a.id, {
          workspace_id: a.workspaceId,
          document_id: a.documentId,
          filename: a.filename,
          content_type: a.contentType,
          size: a.size,
          sha256: a.sha256,
          status: this.blobs.has(a.sha256) ? "ready" : "pending",
          ...audit(a),
        });
    for (const d of state.databases.values())
      if (seen.has(d.id))
        put("databases", d.id, {
          workspace_id: d.workspaceId,
          config: JSON.stringify(d.config),
          ...audit(d),
        });
    for (const p of state.properties.values())
      if (seen.has(p.databaseId))
        put("database_properties", p.id, {
          workspace_id: p.workspaceId,
          database_id: p.databaseId,
          name: p.name,
          type: p.type,
          key: p.key,
          config: JSON.stringify(p.config),
          sort_key: p.sortKey,
          ...audit(p),
        });
    for (const v of state.views.values())
      if (seen.has(v.databaseId))
        put("database_views", v.id, {
          workspace_id: v.workspaceId,
          database_id: v.databaseId,
          name: v.name,
          type: v.type,
          config: JSON.stringify(v.config),
          sort_key: v.sortKey,
          ...audit(v),
        });
    return rows;
  }

  // The database tells the download service a moment later.
  private changed(): void {
    this.changes++;
    if (!this.publishing) {
      this.publishing = true;
      const ms = this.world.random("replication").between(1, 120);
      this.world.schedule(ms, () => this.publishNow(), "io", this.process);
    }
    this.recheck();
  }
  private publishNow(): void {
    this.publishing = false;
    this.published = this.changes;
    for (const bucket of this.buckets.values()) {
      const rows = this.rowsFor(bucket.user);
      const add = (op: "PUT" | "REMOVE", key: string, data?: string) => {
        const slash = key.indexOf("/");
        const checksum = this.world.random("checksums").int(2 ** 31);
        const op_id = String(bucket.log.length + 1);
        const row = { op_id, op, type: key.slice(0, slash), id: key.slice(slash + 1), checksum };
        bucket.log.push(data === undefined ? row : { ...row, data });
        bucket.checksum = (bucket.checksum + checksum) >>> 0;
      };
      for (const [key, data] of rows) if (bucket.sent.get(key) !== data) add("PUT", key, data);
      for (const key of bucket.sent.keys()) if (!rows.has(key)) add("REMOVE", key);
      bucket.sent = rows;
      if (bucket.checkpoint.at <= this.published) bucket.confirmed = bucket.checkpoint.id;
      for (const stream of bucket.streams) this.tell(bucket, stream);
    }
  }

  private tell(bucket: Bucket, stream: Download): void {
    const last = String(bucket.log.length);
    const write = bucket.confirmed > 0 ? String(bucket.confirmed) : undefined;
    const told = `${last} ${write ?? ""}`;
    if (told === stream.told) return;
    stream.told = told;
    const buckets = [
      {
        bucket: `user:${bucket.user}`,
        checksum: bucket.checksum,
        count: bucket.log.length,
        priority: 3,
        subscriptions: [],
      },
    ];
    const say = (line: object) => stream.peer.line(JSON.stringify(line));
    say({
      checkpoint: {
        last_op_id: last,
        ...(write === undefined ? {} : { write_checkpoint: write }),
        buckets,
        streams: [],
      },
    });
    const data = bucket.log.slice(stream.after).map(({ type, id, ...row }) => ({
      ...row,
      object_type: type,
      object_id: id,
      subkey: "",
    }));
    if (data.length > 0)
      say({
        data: {
          bucket: `user:${bucket.user}`,
          data,
          after: String(stream.after),
          next_after: last,
          has_more: false,
        },
      });
    stream.after = bucket.log.length;
    say({ checkpoint_complete: { last_op_id: last } });
  }

  // MARK: HTTP

  http(request: HttpRequest): Promise<HttpAnswer | StreamAnswer> {
    return this.world.as(this.process, () => this.answer(request));
  }

  private userOf({ headers }: HttpRequest): string | undefined {
    const token = headers.authorization?.replace(/^(?:Bearer|Token) /, "");
    return token ? this.sessions.get(token.replace(/^(?:ps|collab)-\d+-/, "")) : undefined;
  }

  private async answer(request: HttpRequest): Promise<HttpAnswer | StreamAnswer> {
    if (!this.isUp) return { status: 503, body: "Restarting" };
    const { method, url } = request;
    const path = url.pathname;
    const body = typeof request.body === "string" ? (JSON.parse(request.body) as unknown) : null;
    const fail = (status: number, code: string, message = code) => ({
      status,
      body: { error: { code, message } },
    });
    const later = () => new Date(Date.now() + 900_000).toISOString();

    if (path === "/auth/sign-in/email") {
      const { email, password } = body as { email: string; password: string };
      const id = email.split("@")[0]!;
      if (password !== PASSWORD || !this.users.includes(id))
        return fail(401, "INVALID_EMAIL_OR_PASSWORD");
      const token = `session-${++this.tokens}-${id}`;
      this.sessions.set(token, id);
      return {
        status: 200,
        body: { token, user: { id, email, name: id, image: null } },
        headers: { "set-auth-token": token },
      };
    }
    if (path.startsWith("/v1/blobs/")) {
      if (url.searchParams.get("type") === "x/refused-by-storage") return { status: 403 };
      this.blobs.add(path.split("/").at(-1)!);
      this.changed();
      return { status: 204 };
    }
    const user = this.userOf(request);
    if (path === "/auth/sign-out") {
      const token = request.headers.authorization?.replace("Bearer ", "");
      if (token) this.sessions.delete(token);
      return { status: 200, body: { success: true } };
    }
    if (path === "/auth/get-session")
      return {
        status: 200,
        body: user
          ? { session: {}, user: { id: user, email: `${user}@x`, name: user, image: null } }
          : null,
      };
    if (!user) return fail(401, "unauthenticated", "Sign in");
    const session = request.headers.authorization!.replace("Bearer ", "");
    const left = this.syncTokens.get(session.replace("Token ", "")) ?? Infinity;
    const isOfPowerSync = path === "/sync/stream" || path === "/write-checkpoint2.json";
    if (isOfPowerSync && left <= Date.now()) {
      this.world.note("server refused an expired token");
      return fail(401, "PSYNC_S2103", "JWT has expired");
    }

    switch (path) {
      case "/v1/sync/token": {
        const token = `ps-${++this.tokens}-${session}`;
        const until = Date.now() + SYNC_TOKEN_MS;
        this.syncTokens.set(token, until);
        const expiresAt = new Date(until).toISOString();
        return { status: 200, body: { endpoint: url.origin, token, expiresAt } };
      }
      case "/v1/collab/token":
        return {
          status: 200,
          body: {
            url: url.origin.replace("http", "ws"),
            token: `collab-${++this.tokens}-${session}`,
            expiresAt: later(),
          },
        };
      case "/v1/sync/upload": {
        const { operations } = body as { operations: AppliedOperation[] };
        const results = [];
        for (const entry of operations) {
          const known = this.ledger.get(entry.id);
          const outcome = known ?? (await this.apply(user, entry));
          if (!known) this.ledger.set(entry.id, { ...outcome, user, operation: entry.operation });
          results.push({
            id: entry.id,
            operation: entry.operation,
            status: outcome.status,
            ...(known ? { duplicate: true } : {}),
            ...(outcome.error ? { error: outcome.error } : {}),
          });
          this.world.note(`server ${known ? "again " : ""}${outcome.status} ${entry.operation}`);
        }
        this.changed();
        return { status: 200, body: { results } };
      }
      case "/v1/attachments/uploads": {
        const input = body as { documentId: string | null; sha256: string; contentType: string };
        if (input.documentId && !this.ports.state.docs.has(input.documentId))
          return fail(404, "not_found", "No such document");
        if (input.contentType === "application/x-msdownload")
          return fail(400, "invalid_input", "Files of this type cannot be attached");
        if (this.blobs.has(input.sha256))
          return { status: 200, body: { upload: null, maxBytes: 1 } };
        const type = encodeURIComponent(input.contentType);
        return {
          status: 200,
          body: {
            upload: {
              method: "PUT",
              url: `${url.origin}/v1/blobs/${input.sha256}?type=${type}`,
              headers: { "content-type": input.contentType },
              expiresAt: later(),
            },
            maxBytes: 1,
          },
        };
      }
      case "/write-checkpoint2.json": {
        const bucket = this.buckets.get(user)!;
        bucket.checkpoint = { id: bucket.checkpoint.id + 1, at: this.changes };
        // Said in the stream once what came before it is in the stream too.
        this.changed();
        return { status: 200, body: { data: { write_checkpoint: String(bucket.checkpoint.id) } } };
      }
      case "/sync/stream": {
        const { buckets, client_id } = body as {
          buckets?: { name: string; after: string }[];
          client_id: string;
        };
        const bucket = this.buckets.get(user)!;
        const after = Number(buckets?.find(({ name }) => name === `user:${user}`)?.after ?? 0);
        return {
          open: (peer) => {
            const stream: Download = { peer, client: client_id, after, told: "" };
            bucket.streams.add(stream);
            const alive = this.world.random("streams").between(120_000, 900_000);
            const good = left - Date.now();
            const over = setTimeout(() => peer.end(), Math.min(alive, good));
            const opened = Date.now();
            const beat = setInterval(() => {
              const seconds = Math.floor((good - (Date.now() - opened)) / 1000);
              peer.line(JSON.stringify({ token_expires_in: Math.max(0, seconds) }));
            }, 20_000);
            peer.onClosed(() => {
              bucket.streams.delete(stream);
              clearTimeout(over);
              clearInterval(beat);
            });
            this.tell(bucket, stream);
          },
        };
      }
    }
    return fail(404, "not_found", `No route ${method} ${path}`);
  }

  // MARK: page text

  private startCollab() {
    const { texts } = this;
    return new Hocuspocus<{ user: string; session: string; level: Level }>({
      quiet: true,
      debounce: 200,
      maxDebounce: 1000,
      onAuthenticate: async ({ token, documentName, connectionConfig }) => {
        const session = token.replace(/^collab-\d+-/, "");
        const user = this.sessions.get(session);
        if (!user) throw new Refused("unauthenticated");
        const level = this.level(user, documentName);
        if (level === "none") throw new Refused("forbidden");
        connectionConfig.readOnly = this.isReadOnly(user, documentName);
        return { user, session, level };
      },
      onLoadDocument: async ({ documentName, document }) => {
        const state = texts.get(documentName);
        if (state) Y.applyUpdate(document, state);
      },
      onStoreDocument: async ({ documentName, document }) => {
        texts.set(documentName, Y.encodeStateAsUpdate(document));
        this.seenTexts.set(documentName, document.getXmlFragment("default").toString());
      },
    });
  }
  private isReadOnly(user: string, documentId: string): boolean {
    const doc = this.ports.state.docs.get(documentId);
    return !doc || doc.deletedAt !== null || !atLeast(this.level(user, documentId), "edit");
  }

  // Everyone in a page hears of a change to what they may do there.
  private recheck(): void {
    for (const [documentId, document] of this.collab.documents) {
      for (const connection of document.getConnections()) {
        const { context } = connection;
        if (!this.sessions.has(context.session)) {
          connection.close({ code: 4401, reason: "unauthenticated" });
          continue;
        }
        const level = this.level(context.user, documentId);
        const readOnly = this.isReadOnly(context.user, documentId);
        const say = (now: Level) =>
          connection.sendStateless(JSON.stringify({ type: "lydie.access", level: now, readOnly }));
        if (level === "none") {
          say("none");
          connection.close({ code: 4403, reason: "forbidden" });
        } else if (level !== context.level || readOnly !== connection.readOnly) {
          context.level = level;
          connection.readOnly = readOnly;
          say(level);
        }
      }
    }
  }

  socket(url: string, peer: SocketPeer): SocketHandler | null {
    if (!this.isUp) return null;
    return this.world.as(this.process, () => {
      const request = new Request(url.replace(/^ws/, "http"));
      const connection = this.collab.handleConnection(peer as never, request);
      const socket = { peer, closed: () => connection.handleClose({ code: 1006, reason: "" }) };
      this.sockets.add(socket);
      return {
        message: (data) => this.world.as(this.process, () => connection.handleMessage(data)),
        closed: (code, reason) => {
          if (!this.sockets.delete(socket)) return;
          this.world.as(this.process, () => connection.handleClose({ code, reason }));
        },
      };
    });
  }

  textOf(documentId: string): string {
    const doc = new Y.Doc();
    const live = this.collab.documents.get(documentId);
    const state = live ? Y.encodeStateAsUpdate(live) : this.texts.get(documentId);
    if (state) Y.applyUpdate(doc, state);
    return doc.getXmlFragment("default").toString();
  }

  // Whether the page ever had this text here: a page that was purged took it along.
  sawText(documentId: string, text: string): boolean {
    return (
      !this.ports.state.docs.has(documentId) &&
      this.seenTexts.get(documentId)?.includes(text) === true
    );
  }

  revoke(user: string): void {
    for (const [token, owner] of this.sessions) if (owner === user) this.sessions.delete(token);
    this.recheck();
  }

  // Down for a while and up again, with everything it had said yes to.
  restart(ms: number): void {
    if (!this.isUp) return;
    this.isUp = false;
    for (const [id, document] of this.collab.documents)
      this.texts.set(id, Y.encodeStateAsUpdate(document));
    for (const socket of [...this.sockets]) {
      socket.peer.close(1012, "restart");
      socket.closed();
    }
    this.sockets.clear();
    for (const bucket of this.buckets.values())
      for (const stream of [...bucket.streams]) stream.peer.end();
    this.world.schedule(
      ms,
      () => {
        this.collab = this.startCollab();
        this.isUp = true;
      },
      "io",
      this.process,
    );
  }
}
