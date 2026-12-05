// One Agent Client Protocol connection: JSON-RPC 2.0, a message per line, over an agent's stdin
// and stdout (https://agentclientprotocol.com, protocol version 1). Only the framing and the
// request bookkeeping are here; what the messages mean is `chat.ts`.
import type { Readable, Writable } from "node:stream";

export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpError";
  }
}

// ACP's code for "sign in first".
export const AUTH_REQUIRED = -32000;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export type AcpHandlers = {
  // A request from the agent; the resolved value is its result. Throw an `AcpError` to refuse.
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
  // The stream ended or broke; requests still open have been rejected with the same error.
  closed(error: Error): void;
  // Why the agent's output ended, when the caller can say more than "it closed" (its process's
  // last words): the connection closes with this message.
  endReason?(): Promise<string | null>;
};

export type AcpConnection = {
  request<T>(method: string, params: unknown): Promise<T>;
  notify(method: string, params: unknown): void;
  close(reason?: string): void;
};

type Message = {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

export function methodNotFound(method: string): AcpError {
  return new AcpError(METHOD_NOT_FOUND, `Method not found: ${method}`);
}

export function connectAcp(
  io: { input: Writable; output: Readable },
  handlers: AcpHandlers,
): AcpConnection {
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let nextId = 1;
  let closed: Error | null = null;
  let buffer = "";

  const write = (message: object) => {
    if (closed) return;
    io.input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };

  const end = (error: Error) => {
    if (closed) return;
    closed = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    handlers.closed(error);
  };

  const receive = (message: Message) => {
    if (typeof message.method === "string") {
      const { id, method, params } = message;
      if (id === undefined || id === null) {
        handlers.notification(method, params);
        return;
      }
      handlers.request(method, params).then(
        (result) => write({ id, result: result ?? null }),
        (error: unknown) =>
          write({
            id,
            error:
              error instanceof AcpError
                ? { code: error.code, message: error.message }
                : { code: INTERNAL_ERROR, message: String((error as Error)?.message ?? error) },
          }),
      );
      return;
    }
    if (typeof message.id !== "number") return;
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (message.error) {
      waiting.reject(
        new AcpError(
          message.error.code ?? INTERNAL_ERROR,
          message.error.message ?? "The agent reported an error",
          message.error.data,
        ),
      );
    } else {
      waiting.resolve(message.result);
    }
  };

  io.output.setEncoding("utf8");
  io.output.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        // Not protocol: some agents print a banner or a warning on stdout.
        continue;
      }
      if (!message || typeof message !== "object") continue;
      try {
        receive(message);
      } catch (error) {
        // A handler that throws on one message must not stop the ones after it.
        console.error("[agents] could not handle a message:", error);
      }
    }
  });
  io.output.on("end", () => {
    const fallback = "The agent closed the connection";
    if (!handlers.endReason) return end(new Error(fallback));
    handlers.endReason().then(
      (reason) => end(new Error(reason ?? fallback)),
      () => end(new Error(fallback)),
    );
  });
  io.output.on("error", (error: Error) => end(error));
  // A write after the agent went away (EPIPE) must not take the process down.
  io.input.on("error", (error: Error) => end(error));

  return {
    request<T>(method: string, params: unknown) {
      if (closed) return Promise.reject(closed);
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        write({ id, method, params });
      });
    },
    notify(method, params) {
      write({ method, params });
    },
    close(reason = "The connection was closed") {
      end(new Error(reason));
    },
  };
}
