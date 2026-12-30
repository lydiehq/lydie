import { dlopen, ptr, suffix, toArrayBuffer } from "bun:ffi";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { Engine, Opened } from "./engine";

const target = process.env.CARGO_TARGET_DIR ?? join(import.meta.dir, "../target");

export function nativeLibrary(): string | null {
  const files = ["release", "debug"].map((dir) => join(target, dir, `libplume_ffi.${suffix}`));
  return files.find((file) => existsSync(file)) ?? null;
}

export function requireLibrary(): string {
  const file = nativeLibrary();
  if (!file) throw new Error(`No library in ${target}: run \`cargo build --release\` first`);
  return file;
}

export type Native = Engine & { call(method: string, input: string): string };

export function nativeEngine(file: string): Native {
  const { symbols } = dlopen(file, {
    plume_call: { args: ["ptr", "usize", "ptr", "usize", "ptr"], returns: "ptr" },
    plume_free: { args: ["ptr", "usize"], returns: "void" },
  });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const length = new BigUint64Array(1);
  const opened = new Map<string, Opened>();

  const call = (method: string, input: string): string => {
    const name = encoder.encode(method);
    const bytes = encoder.encode(input);
    const out = symbols.plume_call(ptr(name), name.length, ptr(bytes), bytes.length, ptr(length));
    if (!out) throw new Error("The library gave nothing back");
    const size = Number(length[0]);
    const text = decoder.decode(toArrayBuffer(out, 0, size));
    symbols.plume_free(out, size);
    return text;
  };

  return {
    name: "native",
    call,
    openSchema(spec) {
      let result = opened.get(spec);
      if (!result) {
        result = JSON.parse(call("schema", spec)) as Opened;
        opened.set(spec, result);
      }
      return result;
    },
    // The input is an object's text, so the schema goes in as its first property.
    run: (schema, input) => call("run", `{"schema":${schema},${input.slice(1)}`),
  };
}
