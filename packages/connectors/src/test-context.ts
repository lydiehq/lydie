// The context the tests here run connectors with: plain fetch, local remotes allowed, no rate
// limit, and the connector's log collected into `logs` when given. A host tests its own context
// (its fetch guard, throttling, request log) against the connectors itself.
import type { AnyConnector, ConnectorContext, Credentials } from "@lydie/connectors-sdk";

export type TestLog = Array<{ step: string; detail?: Record<string, unknown> }>;

export function testContext(options: {
  connector: AnyConnector;
  settings: Record<string, unknown>;
  credentials: Credentials;
  author?: { name: string; email: string };
  signal?: AbortSignal;
  host?: ConnectorContext["host"];
  logs?: TestLog;
}): ConnectorContext {
  const signal = options.signal ?? new AbortController().signal;
  const plain = (input: string | URL | Request, init?: RequestInit) =>
    fetch(input, { ...init, signal: init?.signal ?? signal });
  return {
    settings: options.settings,
    credentials: options.credentials,
    fetch: plain as typeof fetch,
    allowLocal: true,
    assertUrl: async () => {},
    author: options.author ?? { name: "Lydie", email: "publish@lydie.co" },
    log: (step, detail) => {
      options.logs?.push(detail ? { step, detail } : { step });
    },
    signal,
    host: options.host ?? {},
  };
}
