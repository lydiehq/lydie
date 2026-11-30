// Test helpers: fixtures modelled on real upstream responses (trimmed, personal details replaced),
// and a source context that answers from a table of URLs.
import type { SourceContext } from "@lydie/plugin-api/sources";

export const fixture = (name: string) => Bun.file(new URL(name, import.meta.url)).text();
export const json = async <T>(name: string): Promise<T> => JSON.parse(await fixture(name)) as T;

type Answer = string | number | Error;

// Answers the first key the URL starts with (a string is a 200, a number a status, an Error a
// failed request), else 404; records what was asked.
export function context(answers: Record<string, Answer>, signal?: AbortSignal) {
  const asked: string[] = [];
  const ctx: SourceContext = {
    getText: async (url) => {
      asked.push(url);
      const key = Object.keys(answers).find((k) => url.startsWith(k));
      const answer = key === undefined ? 404 : answers[key]!;
      if (answer instanceof Error) throw answer;
      return typeof answer === "number"
        ? { status: answer, contentType: null, text: "" }
        : { status: 200, contentType: null, text: answer };
    },
    ...(signal ? { signal } : {}),
  };
  return { ctx, asked };
}
