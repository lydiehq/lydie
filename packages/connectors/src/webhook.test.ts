import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { connectorContract, helpers, sampleDoc } from "@lydie/connectors-sdk/contract-suite";

import { createWebhookReceiver, type WebhookReceiver } from "./fakes/webhook-receiver";
import { testContext } from "./test-context";
import { signWebhook, verifyWebhook, webhookConnector } from "./webhook";

connectorContract(
  "webhook",
  async () => {
    const receiver = await createWebhookReceiver();
    const { secret } = (
      webhookConnector.auth[0] as unknown as { generate(): { secret: string } }
    ).generate();
    receiver.secret = secret;
    const unpublished = new Set<string>();
    return {
      connector: webhookConnector as never,
      settings: { url: receiver.url },
      credentials: { secret },
      // The receiver checks signatures, so a wrong secret is refused.
      badCredentials: { secret: "whsec_d3JvbmcgcGFzc3dvcmQgZm9yIHRlc3Rz" },
      config: {},
      isLive: async (id) => {
        for (const d of receiver.deliveries) {
          if (d.type === "publication.unpublished")
            unpublished.add(String((d.body.data as { document: { id: string } }).document.id));
        }
        return !unpublished.has(id);
      },
      stop: () => receiver.stop(),
    };
  },
  { context: testContext },
);

describe("webhook connector", () => {
  let receiver: WebhookReceiver;
  const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
  beforeAll(async () => {
    receiver = await createWebhookReceiver();
    receiver.secret = secret;
  });
  afterAll(() => receiver.stop());

  test("signatures follow Standard Webhooks", () => {
    // Test vector from the Standard Webhooks reference implementation.
    const body = '{"test": 2432232314}';
    expect(signWebhook(secret, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, body)).toBe(
      "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    );
    const headers = new Headers({
      "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    });
    expect(verifyWebhook(secret, headers, body, 1614265330_000)).toBe(true);
    expect(verifyWebhook(secret, headers, body.replace("2", "3"), 1614265330_000)).toBe(false);
    expect(verifyWebhook(secret, headers, body, 1614265330_000 + 10 * 60_000)).toBe(false);
  });

  test("a retried delivery carries the same id; failures are retryable", async () => {
    const ctx = testContext({
      connector: webhookConnector as never,
      settings: { url: receiver.url },
      credentials: { secret },
    });
    const session = await webhookConnector.open(
      ctx as never,
      webhookConnector.configSchema.parse({}),
    );
    const rendered = webhookConnector.render(
      sampleDoc(),
      webhookConnector.configSchema.parse({}),
      helpers,
    );
    receiver.fail(1, 503, 7);
    const error = await session
      .publish([{ documentId: "d", externalId: null, rendered, files: [] }])
      .catch((e) => e);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterMs).toBe(7000);
    await session.publish([{ documentId: "d", externalId: null, rendered, files: [] }]);
    const [failed, ok] = receiver.deliveries.slice(-2);
    expect(failed!.id).toBe(ok!.id);
    expect(ok!.verified).toBe(true);
    expect(ok!.type).toBe("publication.published");
    expect((ok!.body.data as { html: string }).html).toContain("<strong>bold</strong>");
    receiver.fail(1, 400);
    const permanent = await session
      .publish([{ documentId: "d", externalId: "d", rendered, files: [] }])
      .catch((e) => e);
    expect(permanent.retryable).toBe(false);
    await session.close();
  });

  // Known to fail: the id is made from the document alone, so a receiver that drops ids it has seen,
  // as Standard Webhooks says to, misses every removal but the first. A run would have to hand the
  // connector something that is new each time and the same for its retries.
  test.failing("a page taken down a second time is told under another id", async () => {
    const ctx = testContext({
      connector: webhookConnector as never,
      settings: { url: receiver.url },
      credentials: { secret },
    });
    const config = webhookConnector.configSchema.parse({});
    const ids: string[] = [];
    for (let run = 0; run < 2; run++) {
      const session = await webhookConnector.open(ctx as never, config);
      await session.unpublish([{ documentId: "d", externalId: "d" }]);
      await session.close();
      ids.push(receiver.deliveries.at(-1)!.id);
    }
    expect(ids[1]).not.toBe(ids[0]!);
  });
});
