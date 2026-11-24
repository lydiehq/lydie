import type { AnyConnector } from "@lydie/connectors-sdk";

import { githubConnector } from "./github";
import { webhookConnector } from "./webhook";
import { wordpressConnector } from "./wordpress";

// Every built-in connector. Adding one: implement `Connector` in one file, add it here, and
// run the contract suite against a fake of the destination (`@lydie/connectors-sdk/contract-suite`).
export const connectors: Readonly<Record<string, AnyConnector>> = Object.fromEntries(
  [githubConnector, wordpressConnector, webhookConnector].map((c) => [c.id, c as AnyConnector]),
);

export function getConnector(id: string): AnyConnector | undefined {
  return Object.hasOwn(connectors, id) ? connectors[id] : undefined;
}

export { githubConnector } from "./github";
export { signWebhook, verifyWebhook, webhookConnector } from "./webhook";
export { wordpressConnector } from "./wordpress";
