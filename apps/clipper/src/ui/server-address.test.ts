import { expect, test } from "bun:test";

import { serverProblem } from "./server-address.ts";

test("http only for this computer, as the manifest allows", () => {
  expect(serverProblem("https://lydie.example.com/v1")).toBeNull();
  expect(serverProblem("http://localhost:4100")).toBeNull();
  expect(serverProblem("http://127.0.0.1:4100")).toBeNull();
  expect(serverProblem("http://192.168.1.5")).toContain("https");
  expect(serverProblem("ftp://example.com")).toContain("server address");
  expect(serverProblem("lydie")).toContain("server address");
});
