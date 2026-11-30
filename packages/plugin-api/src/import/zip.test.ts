import { describe, expect, test } from "bun:test";

import { zipSync } from "fflate";

import { openZip, ZIP_LIMITS, ZipError } from "./zip.ts";

const text = (s: string) => new TextEncoder().encode(s);

describe("openZip", () => {
  test("lists entries and reads each on demand, stored or deflated", async () => {
    const inner = zipSync({ "inside.txt": text("deep") }, { level: 0 });
    const zip = zipSync(
      {
        "Export-1/Page.html": [text("<p>".repeat(500)), { level: 9 }],
        "Export-1/sub/": new Uint8Array(),
        "Export-1/ünïcode name.txt": [text("hello"), { level: 0 }],
        "Part-1.zip": [inner, { level: 0 }],
      },
      { mtime: new Date(2026, 10, 15, 12, 30) },
    );
    const entries = await openZip(new Blob([zip]));
    expect(entries.map((e) => e.path)).toEqual([
      "Export-1/Page.html",
      "Export-1/sub/",
      "Export-1/ünïcode name.txt",
      "Part-1.zip",
    ]);
    const [page, , named, part] = entries;
    expect(page!.size).toBe(1500);
    expect(await page!.text()).toBe("<p>".repeat(500));
    expect(await named!.text()).toBe("hello");
    expect(named!.modified?.getFullYear()).toBe(2026);
    // A stored zip inside is a slice, opened in turn.
    const nested = await openZip(await part!.blob());
    expect(await nested[0]!.text()).toBe("deep");
  });

  test("refuses what is not a zip", async () => {
    await expect(openZip(new Blob([text("not a zip at all")]))).rejects.toBeInstanceOf(ZipError);
  });

  // A zip whose central directory declares other uncompressed sizes than its entries have.
  function withDeclaredSizes(zip: Uint8Array, sizes: Record<string, number>): Blob {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const eocd = zip.byteLength - 22;
    let at = view.getUint32(eocd + 16, true);
    for (let n = view.getUint16(eocd + 10, true); n > 0; n--) {
      const nameLength = view.getUint16(at + 28, true);
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
      if (name in sizes) view.setUint32(at + 24, sizes[name]!, true);
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return new Blob([zip as BlobPart]);
  }

  test("an entry declaring a huge size fails when read, naming it, without allocating it", async () => {
    const zip = zipSync({
      "big.bin": [text("tiny"), { level: 0 }],
      "bomb.html": [text("hello hello hello"), { level: 9 }],
      "long.md": [text("# a page"), { level: 0 }],
      "fine.md": text("# fine"),
    });
    const entries = await openZip(
      withDeclaredSizes(zip, {
        "big.bin": ZIP_LIMITS.entryBytes + 1,
        "bomb.html": 10 * 1024 ** 2,
        "long.md": ZIP_LIMITS.textBytes + 1,
      }),
    );
    const [big, bomb, long, fine] = entries;
    await expect(big!.read()).rejects.toThrow(/big\.bin is too large to import/);
    await expect(bomb!.text()).rejects.toThrow(/bomb\.html cannot be imported/);
    await expect(long!.text()).rejects.toThrow(/long\.md is too large to import as a page/);
    await expect(long!.read()).resolves.toEqual(text("# a page"));
    expect(await fine!.text()).toBe("# fine");
  });

  test("refuses a zip whose entries together declare more than the total limit", async () => {
    const zip = zipSync({ "a.bin": text("a"), "b.bin": text("b") });
    const blob = withDeclaredSizes(zip, { "a.bin": 0xfffffff0, "b.bin": 0xfffffff0 });
    await expect(openZip(blob)).rejects.toThrow(/more than 4 GB/);
  });
});
