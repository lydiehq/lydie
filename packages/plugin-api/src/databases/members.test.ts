import { expect, test } from "bun:test";

import { personLabel } from "./members.ts";

const members = new Map([
  ["u1", { userName: "Maya Lindqvist", userEmail: "maya@example.com" }],
  ["u2", { userName: null, userEmail: "jonas@example.com" }],
]);

test.each([
  ["createdBy", "u1", "Maya Lindqvist"],
  ["createdBy", "u2", "jonas@example.com"],
  ["createdBy", "local", "Me"],
  ["updatedBy", "agent:claude-code:a1:u1", "Claude Code"],
  ["updatedBy", "system:file-bridge", "File sync"],
  ["createdBy", "u9", "A former member"],
  // A name typed into a person property stays as typed.
  ["person", "Ana from accounting", "Ana from accounting"],
] as const)("a %s of %s reads %s", (type, ref, label) => {
  expect(personLabel(type, ref, members)).toBe(label);
});
