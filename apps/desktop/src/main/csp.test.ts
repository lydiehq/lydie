import { expect, it } from "bun:test";

import { productionCsp } from "./csp.ts";

const connect = (apiUrl: string) =>
  productionCsp(apiUrl)
    .split("; ")
    .find((directive) => directive.startsWith("connect-src "));

it("lets the page connect to the hosted service and the lookups, and nothing else", () => {
  expect(connect("https://api.lydie.co")).toBe(
    "connect-src 'self' https://api.lydie.co wss://collab.lydie.co https://openlibrary.org " +
      "https://en.wikipedia.org https://www.wikidata.org",
  );
});

it("lets the page connect to another core and the collab server it names", () => {
  expect(connect("https://notes.example.com/core")).toStartWith(
    "connect-src 'self' https://notes.example.com wss: https://openlibrary.org",
  );
  expect(connect("http://localhost:4100")).toStartWith(
    "connect-src 'self' http://localhost:4100 ws: wss: https://openlibrary.org",
  );
});
