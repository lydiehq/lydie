// The refusals an operation's definition implies: a scope the caller lacks, an input its schema
// does not take, an id that names nothing.
import type { AnyOperation, Scope } from "@lydie/contract";
import { hasScope } from "@lydie/contract";

import { UNKNOWN } from "./operations.ts";
import type { Action } from "./recording.ts";

const WRONG: readonly unknown[] = [undefined, null, 7, "", "no id", [], {}, [7], { x: { y: [] } }];

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function lackingScope(op: AnyOperation): Scope[] {
  const others = (["docs:read", "inbox:write"] as const).filter((scope) =>
    op.scopes.some((needed) => !hasScope([scope], needed)),
  );
  return others.slice(0, 1);
}

// `good` is an input the operation takes; each refused one differs from it in one field.
export function impliedRefusals(op: AnyOperation, good: Record<string, unknown>): Action[] {
  const call = (input: unknown): Action => ({ do: "execute", operation: op.id, input });
  const refused: Action[] = [
    { do: "execute", operation: op.id, input: good, as: { scopes: lackingScope(op) } },
  ];
  const fields = Object.keys((op.input as unknown as { shape?: object }).shape ?? good);
  for (const field of fields) {
    // One value of each kind the field does not take, up to three.
    const wrong = WRONG.map((value) => ({ ...good, [field]: value })).filter(
      (input) => !op.input.safeParse(input).success,
    );
    refused.push(...wrong.slice(0, 3).map(call));
  }
  for (const [field, value] of Object.entries(good)) {
    if (typeof value === "string" && UUID.test(value)) {
      refused.push(call({ ...good, [field]: UNKNOWN }));
    } else if (Array.isArray(value) && value.some((v) => typeof v === "string" && UUID.test(v))) {
      refused.push(call({ ...good, [field]: [...value.slice(0, -1), UNKNOWN] }));
    }
  }
  return refused;
}
