import { describe, expect, it } from "bun:test";

import { z } from "zod";

import {
  defineOperation,
  inputKeys,
  operations,
  REDACTED,
  redactInput,
  undeclaredSecrets,
} from "./index.ts";

const base = {
  summary: "x",
  output: z.object({}),
  scopes: [] as const,
  destructive: false,
  idempotent: true,
};

const connect = defineOperation({
  ...base,
  id: "test.connect",
  input: z.object({
    name: z.string(),
    credentials: z.record(z.string(), z.string()).optional(),
    password: z.string().nullable().optional(),
  }),
  secrets: ["credentials", "password"],
});

describe("redactInput", () => {
  it("replaces the values of declared keys and keeps the rest", () => {
    const input = { name: "Blog", credentials: { token: "ghp_live_1234" }, password: "hunter22" };
    const logged = redactInput(connect, input);
    expect(logged).toEqual({ name: "Blog", credentials: REDACTED, password: REDACTED });
    expect(JSON.stringify(logged)).not.toContain("ghp_live_1234");
    expect(JSON.stringify(logged)).not.toContain("hunter22");
    // The input the operation runs with is not touched.
    expect(input.credentials).toEqual({ token: "ghp_live_1234" });
  });

  it("leaves absent, undefined and null values as they are", () => {
    expect(redactInput(connect, { name: "Blog" })).toEqual({ name: "Blog" });
    expect(redactInput(connect, { name: "Blog", password: null })).toEqual({
      name: "Blog",
      password: null,
    });
    const input = { name: "Blog", credentials: undefined };
    expect(redactInput(connect, input)).toBe(input);
  });

  it("returns the input itself for operations without secrets and for non-objects", () => {
    const input = { name: "x" };
    expect(redactInput({}, input)).toBe(input);
    expect(redactInput(connect, null)).toBeNull();
    expect(redactInput(connect, "credentials")).toBe("credentials");
  });
});

describe("secret declarations", () => {
  it("must name input keys", () => {
    expect(() =>
      defineOperation({
        ...base,
        id: "test.bad",
        input: z.object({ name: z.string() }),
        secrets: ["token"],
      }),
    ).toThrow(/secrets token are not input keys/);
  });

  it("finds keys in objects, unions, intersections and pipes", () => {
    const schema = z
      .union([
        z.object({ a: z.string(), apiKey: z.string() }),
        z.object({ b: z.string() }).and(z.object({ newPassword: z.string() })),
      ])
      .transform((value) => value);
    expect(inputKeys(schema).sort()).toEqual(["a", "apiKey", "b", "newPassword"]);
    expect(undeclaredSecrets({ input: schema }).sort()).toEqual(["apiKey", "newPassword"]);
    expect(undeclaredSecrets({ input: schema, secrets: ["apiKey"] })).toEqual(["newPassword"]);
  });

  // Mutations whose input has a key named like a secret, with why logging it is no leak. None
  // today; a new operation taking a secret declares it (`secrets`) instead.
  const allowed: Record<string, Record<string, string>> = {};

  it.each(Object.values(operations).filter((op) => op.kind === "mutation"))(
    "$id declares every input key named like a secret",
    (op) => {
      const undeclared = undeclaredSecrets(op).filter((key) => !allowed[op.id]?.[key]);
      expect(undeclared, `${op.id}: declare secrets: [${undeclared.join(", ")}]`).toEqual([]);
    },
  );

  it("allow-lists only keys that exist and are not declared", () => {
    for (const [id, keys] of Object.entries(allowed)) {
      const op = operations[id as keyof typeof operations];
      expect(op, id).toBeDefined();
      for (const key of Object.keys(keys)) expect(undeclaredSecrets(op)).toContain(key);
    }
  });
});

describe("validation errors", () => {
  // invalid_input carries Zod's issues as `details` and its prettified message: neither may echo
  // the value that failed (Zod 4 adds `input` to issues only with `reportInput`).
  it("do not repeat a secret value", () => {
    const secret = "wp-app-password-9f8e7d";
    const schema = z.object({
      credentials: z.object({
        username: z.string(),
        applicationPassword: z.string().regex(/^[a-z]{4}( [a-z]{4}){5}$/),
        token: z.enum(["a", "b"]),
        pin: z.string().max(4),
      }),
    });
    const result = schema.safeParse({
      credentials: { username: 7, applicationPassword: secret, token: secret, pin: secret },
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error!.issues)).not.toContain(secret);
    expect(z.prettifyError(result.error!)).not.toContain(secret);
  });
});
