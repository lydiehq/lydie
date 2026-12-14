import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { canRecognize, createVisionRecognizer, helperPath, runHelper } from "./text-recognition.ts";

let dir: string;

// A stand-in for the helper: a shell script that writes what a test wants.
function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lydie-ocr-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the helper's process", () => {
  it("gives back the pages it wrote", async () => {
    const helper = script(
      "pages",
      `cat > /dev/null
echo '{"type":"page","page":1,"source":"text-layer","text":"Carried"}'
echo '{"type":"page","page":2,"source":"ocr","text":"Seen","lines":[{"text":"Seen","box":[0.12345678,0.2,0.5,0.05],"confidence":0.9},{"text":"no box"}]}'
echo '{"type":"done","pages":2}'`,
    );
    const recognizer = createVisionRecognizer(helper);
    expect(
      await recognizer.recognize(
        new Uint8Array([1]),
        { contentType: "application/pdf", filename: "a.pdf" },
        {},
      ),
    ).toEqual({
      source: "ocr",
      pages: [
        { page: 1, text: "Carried" },
        {
          page: 2,
          text: "Seen",
          lines: [{ text: "Seen", box: [0.1235, 0.2, 0.5, 0.05], confidence: 0.9 }],
        },
      ],
    });
  });

  it("fails with what the helper reported", async () => {
    const helper = script("refuses", `echo '{"type":"error","message":"Not a PDF"}'; exit 1`);
    await expect(runHelper(helper, "pdf", new Uint8Array([1]))).rejects.toThrow("Not a PDF");
  });

  it("stops a helper that says nothing, and one that ends early", async () => {
    const stalled = script("stalls", "sleep 30");
    const started = Date.now();
    await expect(runHelper(stalled, "image", null, { idleMs: 100 })).rejects.toThrow(
      "stopped responding",
    );
    await runHelper(stalled, "image", null, { idleMs: 100 }).catch(() => {});
    expect(Date.now() - started).toBeLessThan(5000);

    const partial = script("partial", `echo '{"type":"page","page":1,"source":"ocr","text":"a"}'`);
    await expect(
      createVisionRecognizer(partial).recognize(
        new Uint8Array([1]),
        { contentType: "image/png", filename: "a.png" },
        {},
      ),
    ).rejects.toThrow("before the end");
  });

  it("stops when asked to", async () => {
    const abort = new AbortController();
    const running = runHelper(script("waits", "sleep 30"), "image", null, { signal: abort.signal });
    abort.abort();
    await expect(running).rejects.toThrow("Stopped");
  });

  it("is not there when the helper cannot start or says it cannot recognise", async () => {
    expect(await canRecognize(join(dir, "missing"))).toBe(false);
    expect(await canRecognize(script("old", "exit 2"))).toBe(false);
    expect(await canRecognize(script("new", `echo '{"type":"ready"}'`))).toBe(true);
  });

  it("takes PDFs and pictures, not other files", () => {
    const { accepts } = createVisionRecognizer("unused");
    expect(accepts({ contentType: "image/heic", filename: "IMG_1.HEIC" })).toBe(true);
    expect(accepts({ contentType: "application/octet-stream", filename: "scan.JPG" })).toBe(true);
    expect(accepts({ contentType: "application/pdf", filename: "a" })).toBe(true);
    expect(accepts({ contentType: "image/svg+xml", filename: "logo.svg" })).toBe(false);
    expect(accepts({ contentType: "audio/mpeg", filename: "a.mp3" })).toBe(false);
  });
});

// The real helper (native/build/lydie-ocr, `bun run build:native`), where this Mac has it.
const built = helperPath(resolve(import.meta.dirname, "../../out/main"));
const real = built && (await canRecognize(built)) ? built : null;

describe.skipIf(!real)("Vision on this Mac", () => {
  it("reads print and handwriting-like script from a picture, line by line", async () => {
    const card = readFileSync(resolve(import.meta.dirname, "../../test/fixtures/recipe-card.png"));
    const text = await createVisionRecognizer(real!).recognize(
      new Uint8Array(card),
      { contentType: "image/png", filename: "recipe-card.png" },
      {},
    );
    expect(text?.source).toBe("ocr");
    expect(text?.pages).toHaveLength(1);
    const page = text!.pages[0]!;
    expect(page.text).toContain("cinnamon rolls");
    expect(page.text).toContain("Plenty of butter");
    expect(page.lines).toHaveLength(3);
    for (const line of page.lines!) {
      expect(line.box.every((n) => n >= 0 && n <= 1)).toBe(true);
    }
    // Top to bottom.
    expect(page.lines!.map((line) => line.box[1])).toEqual(
      page.lines!.map((line) => line.box[1]).sort((a, b) => a - b),
    );
  });

  it("says what is wrong with bytes that are no picture", async () => {
    await expect(runHelper(real!, "image", new TextEncoder().encode("nothing"))).rejects.toThrow(
      "Not an image",
    );
  });
});
