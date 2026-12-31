import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import {
  type Connector,
  ConnectorError,
  httpError,
  type PublishResult,
  toHtml,
  withoutAppLinks,
} from "@lydie/connectors-sdk";
import { z } from "zod";

// Signed outgoing webhooks: the escape hatch to Zapier, Make, n8n and anything with an HTTP
// endpoint. Events follow the Standard Webhooks spec (https://www.standardwebhooks.com):
// `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64 HMAC-SHA256 of
// "id.timestamp.body">` with a `whsec_` secret, so existing verifier libraries work. The id is
// derived from the run, the document and the content hash, so a retried delivery carries the same id
// and receivers can drop duplicates (delivery is at least once), and the same change made again
// later carries another.

const Settings = z.object({
  url: z.url().describe("Where events are POSTed."),
});

const Config = z.object({
  include: z
    .array(z.enum(["markdown", "html"]))
    .default(["markdown", "html"])
    .describe("Body formats in each event."),
});

type Settings = z.infer<typeof Settings>;
type Config = z.infer<typeof Config>;

export type WebhookEvent = {
  type:
    "publication.published" | "publication.updated" | "publication.unpublished" | "connection.test";
  timestamp: string;
  data: Record<string, unknown>;
};

export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return `v1,${mac}`;
}

// What a receiver does (also used by the tests' receiver): constant-time compare, 5 minute window.
export function verifyWebhook(
  secret: string,
  headers: Headers,
  body: string,
  now = Date.now(),
): boolean {
  const id = headers.get("webhook-id");
  const timestamp = Number(headers.get("webhook-timestamp"));
  const signatures = headers.get("webhook-signature");
  if (!id || !signatures || !Number.isFinite(timestamp)) return false;
  if (Math.abs(now / 1000 - timestamp) > 300) return false;
  const expected = signWebhook(secret, id, timestamp, body);
  return signatures.split(" ").some((candidate) => {
    const a = Buffer.from(candidate);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const webhookConnector: Connector<Settings, Config> = {
  id: "webhook",
  name: "Webhook",
  description:
    "Sends signed JSON events to a URL when documents are published, updated or removed.",
  auth: [
    {
      type: "generated",
      label: "Signing secret",
      generate: () => ({ secret: `whsec_${randomBytes(24).toString("base64")}` }),
      reveal: ["secret"],
    },
  ],
  settingsSchema: Settings,
  configSchema: Config,
  capabilities: {
    format: "json",
    remoteState: false,
    pull: false,
    conflicts: "none",
    assets: "link",
    unpublish: "notify",
    drafts: false,
    schedule: false,
  },
  rateLimit: { capacity: 60, refillPerMinute: 120 },

  async validate(ctx) {
    await deliver(ctx, "msg_test_" + randomBytes(8).toString("hex"), {
      type: "connection.test",
      timestamp: new Date().toISOString(),
      data: {},
    });
    return { account: new URL(ctx.settings.url).host };
  },

  render(doc, config, helpers) {
    const payload: Record<string, unknown> = {
      document: {
        id: doc.id,
        title: doc.title,
        properties: doc.properties,
        path: doc.path,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      },
    };
    if (config.include.includes("markdown")) payload.markdown = withoutAppLinks(doc.markdown);
    if (config.include.includes("html")) payload.html = toHtml(doc.markdown, helpers);
    const content = stableJson(payload);
    return { key: doc.id, title: doc.title, payload, content, rewrites: [] };
  },

  hash: (rendered) => sha256(rendered.content),

  async open(ctx, _config, run) {
    const deliveryId = (documentId: string, what: string) =>
      `msg_${sha256(`${run?.id ?? ""}:${documentId}:${what}`).slice(0, 32)}`;
    return {
      async publish(items) {
        const results: PublishResult[] = [];
        for (const item of items) {
          const hash = sha256(item.rendered.content);
          const event: WebhookEvent = {
            type: item.externalId ? "publication.updated" : "publication.published",
            timestamp: new Date().toISOString(),
            data: { ...(item.rendered.payload as Record<string, unknown>), contentHash: hash },
          };
          await deliver(ctx, deliveryId(item.documentId, hash), event);
          results.push({
            documentId: item.documentId,
            externalId: item.documentId,
            url: null,
            remoteHash: hash,
          });
        }
        return results;
      },
      async unpublish(items) {
        for (const item of items) {
          await deliver(ctx, deliveryId(item.documentId, "unpublished"), {
            type: "publication.unpublished",
            timestamp: new Date().toISOString(),
            data: { document: { id: item.documentId } },
          });
        }
      },
      async close() {},
    };
  },
};

async function deliver(
  ctx: Parameters<Connector<Settings, Config>["validate"]>[0],
  id: string,
  event: WebhookEvent,
): Promise<void> {
  const secret = ctx.credentials.secret;
  if (!secret) throw new ConnectorError("auth", "The connection has no signing secret");
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await ctx.fetch(ctx.settings.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Lydie-Webhooks/1",
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signWebhook(secret, id, timestamp, body),
    },
    body,
  });
  ctx.log("delivery", { id, type: event.type, status: response.status });
  if (!response.ok) throw await httpError(response, `Webhook ${event.type}`);
  await response.body?.cancel();
}
