import { expect, test } from "bun:test";

import { withEndingsOf } from "./content.ts";

test("text takes the line endings of the file it goes into", () => {
  expect(withEndingsOf("a\r\nb\r\n", "a\nnew\n")).toBe("a\r\nnew\r\n");
  expect(withEndingsOf("a\nb\n", "a\r\nnew\r\n")).toBe("a\nnew\n");
  // No final newline is added or lost, and a file of one line says nothing.
  expect(withEndingsOf("a\r\nb", "x\ny")).toBe("x\r\ny");
  expect(withEndingsOf("a", "x\ny\r\n")).toBe("x\ny\r\n");
  expect(withEndingsOf("", "x\r\n")).toBe("x\r\n");
});

test("in a file with both, lines it has keep theirs and others follow most of it", () => {
  const file = "win\r\nunix\nwin 2\r\n\r\nwin 3\r\n\nend\r\n";
  expect(withEndingsOf(file, "unix\nwin\nnew\n")).toBe("unix\nwin\r\nnew\r\n");
  // The same text is the same bytes; as LF only, its empty lines follow most of the file.
  expect(withEndingsOf(file, file)).toBe(file);
  expect(withEndingsOf(file, "win\n\nunix\n")).toBe("win\r\n\r\nunix\n");
});
