import type { SourceContext } from "@lydie/plugin-api/sources";

// A source's error for the person, with what went wrong at the source.
export class SourceError extends Error {}

export async function getText(ctx: SourceContext, url: string, what: string): Promise<string> {
  let res: Awaited<ReturnType<SourceContext["getText"]>>;
  try {
    res = await ctx.getText(url);
  } catch (error) {
    if (ctx.signal?.aborted) throw error;
    throw new SourceError(`Could not reach ${what}. Check your connection and try again.`);
  }
  if (res.status === 404) throw new SourceError(`${what} has nothing at that address.`);
  if (res.status === 429)
    throw new SourceError(`${what} asks to slow down. Try again in a minute.`);
  if (res.status >= 400) throw new SourceError(`${what} answered with an error (${res.status}).`);
  return res.text;
}

export async function getJson<T>(ctx: SourceContext, url: string, what: string): Promise<T> {
  const text = await getText(ctx, url, what);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SourceError(`${what} sent something that is not JSON.`);
  }
}

// "2026-11-27" from an ISO date or an RSS date ("Sat, 28 Nov 2026 02:58:51 +1300"); null if neither.
export function isoDate(text: string | null | undefined): string | null {
  if (!text) return null;
  const iso = /^\d{4}-\d{2}-\d{2}/.exec(text.trim());
  if (iso) return iso[0];
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}

export const posterMarkdown = (url: string | null | undefined, alt: string) =>
  url ? `![${alt.replace(/[[\]]/g, "")}](${url})` : "";

// Paragraphs joined, empty ones left out.
export const joinBlocks = (...blocks: (string | null | undefined)[]) =>
  blocks.filter((b) => b && b.trim()).join("\n\n");
