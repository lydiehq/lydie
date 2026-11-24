import { z } from "zod";

// What a logged input holds in place of a value its operation declares secret (`secrets`). A
// marker, not a removed key: a logged `connection.update` without `credentials` keeps the old
// ones, so dropping the key would record a different change from the one made.
export const REDACTED = "[redacted]";

// The input with the value of every key its operation declares secret replaced by REDACTED.
// Absent, undefined and null values stay as they are: they hold no secret, and null can mean
// "remove it" (a share link's password). Use it for every copy of an input that is kept or sent
// on (logs, journals), never for the input an operation runs with. Returns the input itself when
// there is nothing to replace.
export function redactInput(op: { secrets?: readonly string[] }, input: unknown): unknown {
  if (!op.secrets?.length || !input || typeof input !== "object" || Array.isArray(input)) {
    return input;
  }
  const record = input as Record<string, unknown>;
  const present = op.secrets.filter((key) => Object.hasOwn(record, key) && record[key] != null);
  if (present.length === 0) return input;
  const out = { ...record };
  for (const key of present) out[key] = REDACTED;
  return out;
}

// Top-level keys of an input schema: an object's, every option's of a union, both sides of an
// intersection, the input side of a pipe.
export function inputKeys(schema: z.ZodType): string[] {
  const keys = new Set<string>();
  const visit = (s: z.ZodType) => {
    if (s instanceof z.ZodObject) for (const key of Object.keys(s.shape)) keys.add(key);
    else if (s instanceof z.ZodUnion) for (const option of s.options) visit(option as z.ZodType);
    else if (s instanceof z.ZodIntersection) {
      visit(s._zod.def.left as z.ZodType);
      visit(s._zod.def.right as z.ZodType);
    } else if (s instanceof z.ZodPipe) visit(s.in as z.ZodType);
  };
  visit(schema);
  return [...keys];
}

// Input keys named like a secret: credentials, password, token, secret, apiKey, also as the end of
// a longer name (accessToken, newPassword). Case-insensitive.
export const SECRET_KEY = /(credentials|password|token|secret|api_?key)$/i;

// Keys of an operation's input that look like a secret and are not declared in `secrets`. The
// registries' guard tests fail on any not on their allow-list.
export function undeclaredSecrets(op: { input: z.ZodType; secrets?: readonly string[] }): string[] {
  return inputKeys(op.input).filter((key) => SECRET_KEY.test(key) && !op.secrets?.includes(key));
}
