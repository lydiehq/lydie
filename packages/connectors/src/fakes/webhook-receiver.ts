import { verifyWebhook } from "../webhook";

// A webhook endpoint like a Zapier/n8n catch hook: records every delivery, verifies its Standard
// Webhooks signature when it knows the secret, and can fail on purpose (retries).

export type Delivery = {
  id: string;
  type: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
  verified: boolean | null;
  status: number;
};

export type WebhookReceiver = {
  url: string;
  deliveries: Delivery[];
  secret: string | null;
  // The next `count` deliveries answer `status` (with Retry-After when given).
  fail(count: number, status: number, retryAfterSeconds?: number): void;
  stop(): Promise<void>;
};

export async function createWebhookReceiver(): Promise<WebhookReceiver> {
  const deliveries: Delivery[] = [];
  let failures: { count: number; status: number; retryAfter?: number } | null = null;
  const receiver: WebhookReceiver = {
    url: "",
    deliveries,
    secret: null,
    fail(count, status, retryAfterSeconds) {
      failures = {
        count,
        status,
        ...(retryAfterSeconds === undefined ? {} : { retryAfter: retryAfterSeconds }),
      };
    },
    async stop() {
      await server.stop(true);
    },
  };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const text = await request.text();
      let status = 200;
      const headers: Record<string, string> = {};
      if (failures && failures.count > 0) {
        failures.count--;
        status = failures.status;
        if (failures.retryAfter !== undefined) headers["retry-after"] = String(failures.retryAfter);
      }
      const body = JSON.parse(text) as Record<string, unknown>;
      const verified = receiver.secret
        ? verifyWebhook(receiver.secret, request.headers, text)
        : null;
      // A receiver that checks signatures refuses forged ones.
      if (verified === false) status = 401;
      deliveries.push({
        id: request.headers.get("webhook-id") ?? "",
        type: String(body.type),
        body,
        headers: Object.fromEntries(request.headers),
        verified,
        status,
      });
      return new Response(status < 300 ? "ok" : "nope", { status, headers });
    },
  });
  receiver.url = `http://localhost:${server.port}/hooks/catch`;
  return receiver;
}
