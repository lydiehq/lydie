import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { checkRepository, findPrivate } from "./check-private.ts";

function rules(file: string, text: string) {
  return findPrivate(file, text).map((f) => f.rule);
}

describe("findPrivate", () => {
  it("finds private packages, the repository, the host and source paths", () => {
    expect(rules("a.ts", "// the @lydie-core/api package")).toEqual([
      "private package or repository",
    ]);
    expect(rules("README.md", "See lydiehq/lydie-core.")).toEqual([
      "private package or repository",
    ]);
    expect(rules("a.ts", `const url = "https://core.lydie.co/health";`)).toEqual(["private host"]);
    expect(rules("a.ts", "// like services/collab/src/codec.ts")).toEqual(["private source path"]);
    expect(rules("a.ts", "// see infra/index.ts and infra/config")).toEqual([
      "private source path",
      "private source path",
    ]);
  });

  it("leaves public hosts and similar paths alone", () => {
    expect(
      rules("a.ts", `fetch("https://api.lydie.co"); fetch("https://score.lydie.com")`),
    ).toEqual([]);
    expect(rules("a.ts", "packages/services/apis and my-services/api")).toEqual([]);
  });

  it("finds home folders except made-up ones", () => {
    expect(rules("a.ts", `const p = "/Users/jane/projects/x";`)).toEqual(["home folder"]);
    expect(rules("a.ts", `const p = "file:///home/jane/notes";`)).toEqual(["home folder"]);
    expect(rules("a.ts", `"C:/Users/jane/AppData"`)).toEqual(["home folder"]);
    expect(rules("a.ts", `"/Users/me/Notes", "/home/maya/notes", "C:/Users/a/x"`)).toEqual([]);
    expect(rules("a.ts", "plugins/home/src/Home.tsx")).toEqual([]);
  });

  it("reports the line", () => {
    expect(findPrivate("a.ts", "one\ntwo core.lydie.co\n")[0]?.line).toBe(2);
  });

  it("allows only the listed rules in the listed files", () => {
    expect(rules("scripts/check-boundaries.ts", `startsWith("@lydie-core/")`)).toEqual([]);
    expect(rules("scripts/check-boundaries.ts", "/Users/jane/")).toEqual(["home folder"]);
  });
});

describe("checkRepository", () => {
  it("finds nothing in this repository", () => {
    expect(checkRepository(resolve(import.meta.dir, ".."))).toEqual([]);
  });
});
