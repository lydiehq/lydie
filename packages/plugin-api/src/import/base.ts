import type { FromBaseOptions, FromBaseResult } from "@lydie/contract";

// A .base file's text as a collection, read as the file bridge reads it. The YAML parser comes
// with `@lydie/contract/files`, loaded on first use.
export async function readBase(text: string, options: FromBaseOptions): Promise<FromBaseResult> {
  const { fromBase } = await import("@lydie/contract/files");
  return fromBase(text, options);
}
