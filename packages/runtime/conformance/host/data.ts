import { hex, same, thrown } from "./case.ts";
import type { HostCase, Scope } from "./case.ts";

const digest = async (scope: Scope, bytes: Uint8Array<ArrayBuffer>) =>
  hex(await scope.crypto.subtle.digest("SHA-256", bytes));
const binary = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const EURO = [0xe2, 0x82, 0xac];

export const data: HostCase[] = [
  {
    global: "crypto.getRandomValues",
    name: "fills arrays of the sizes that are asked for, and answers the same array",
    run({ crypto }) {
      for (const size of [0, 1, 10, 16, 32, 4_096]) {
        const bytes = new Uint8Array(size);
        if (crypto.getRandomValues(bytes) !== bytes) return `another array for ${size}`;
        // For 16 random bytes to be all zero is as likely as two ids to be the same.
        if (size >= 16 && bytes.every((byte) => byte === 0)) return `${size} zeros`;
      }
      return null;
    },
  },
  {
    global: "crypto.getRandomValues",
    name: "fills a view and nothing beside it, otherwise each time",
    run({ crypto }) {
      const whole = new Uint8Array(48);
      crypto.getRandomValues(whole.subarray(16, 32));
      const again = crypto.getRandomValues(new Uint8Array(16));
      const beside = [...whole.subarray(0, 16), ...whole.subarray(32)].some((byte) => byte !== 0);
      return same([beside, hex(whole.subarray(16, 32)) === hex(again)], [false, false]);
    },
  },
  {
    global: "crypto.subtle",
    name: "SHA-256 of the standard's examples",
    async run(scope) {
      const have = [
        await digest(scope, ascii("")),
        await digest(scope, ascii("abc")),
        await digest(scope, ascii("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
        await digest(scope, new Uint8Array(1_000_000).fill(0x61)),
      ];
      return same(have, [
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
      ]);
    },
  },
  {
    global: "crypto.subtle",
    name: "takes a view as the bytes it shows",
    async run(scope) {
      const view = ascii("xxabcxx").subarray(2, 5);
      return same(await digest(scope, view), await digest(scope, ascii("abc")));
    },
  },
  {
    global: "structuredClone",
    name: "copies what a store holds: nested, with Map, Set, Date and bytes",
    run({ structuredClone }) {
      const from = {
        rows: new Map([["a", { title: "Å", tags: ["x", null], at: new Date(5) }]]),
        ids: new Set(["b", "c"]),
        bytes: new Uint8Array([1, 2, 3]),
        none: undefined,
      };
      const to = structuredClone(from);
      from.rows.get("a")!.tags.push("later");
      from.rows.set("z", from.rows.get("a")!);
      from.ids.add("d");
      from.bytes[0] = 9;
      const row = to.rows.get("a")!;
      return same(
        [
          to.rows.size,
          row.title,
          row.tags,
          row.at.getTime(),
          [...to.ids],
          [...to.bytes],
          "none" in to,
        ],
        [1, "Å", ["x", null], 5, ["b", "c"], [1, 2, 3], true],
      );
    },
  },
  {
    global: "btoa",
    name: "every byte there and back, and each length of padding",
    run({ btoa, atob }) {
      const all = Uint8Array.from({ length: 256 }, (_, byte) => byte);
      const back = ascii(atob(btoa(binary(all))));
      return same(
        [
          hex(back) === hex(all),
          btoa(""),
          btoa("a"),
          btoa("ab"),
          btoa("abc"),
          btoa("\xff\xfe\xfd"),
        ],
        [true, "", "YQ==", "YWI=", "YWJj", "//79"],
      );
    },
  },
  {
    global: "btoa",
    name: "refuses text that is no bytes; as UTF-8 it goes",
    async run({ btoa, atob, TextEncoder, TextDecoder }) {
      const text = "Ærø – 日本 😀";
      const sent = btoa(binary(new TextEncoder().encode(text)));
      const back = new TextDecoder().decode(ascii(atob(sent)));
      return same([(await thrown(() => btoa("日"))) !== null, back], [true, text]);
    },
  },
  {
    global: "atob",
    name: "takes base64 without its padding, and throws for what is none",
    async run({ atob }) {
      return same(
        [
          atob("YQ"),
          atob("YWI"),
          (await thrown(() => atob("Y!Q="))) !== null,
          (await thrown(() => atob("Y"))) !== null,
        ],
        ["a", "ab", true, true],
      );
    },
  },
  {
    global: "TextEncoder",
    name: "writes UTF-8, with a mark in place of half a pair",
    run({ TextEncoder }) {
      const encoder = new TextEncoder();
      const have = ["", "aé€😀", "a\ud83db", "\ufeff"].map((text) => hex(encoder.encode(text)));
      return same(have, ["", "61c3a9e282acf09f9880", "61efbfbd62", "efbbbf"]);
    },
  },
  {
    global: "TextDecoder",
    name: "strict, throws for bytes that are not UTF-8",
    async run({ TextDecoder }) {
      const names: (string | null)[] = [];
      for (const bytes of [[0xff], [0xc3], [0x61, 0xe2, 0x82], [0xc0, 0x80], [0xed, 0xa0, 0x80]])
        names.push(
          await thrown(() =>
            new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes)),
          ),
        );
      return same(names, Array(5).fill("TypeError"));
    },
  },
  {
    global: "TextDecoder",
    name: "not strict, puts a mark in place of each part that is none",
    run({ TextDecoder }) {
      const decode = (...bytes: number[]) => new TextDecoder().decode(Uint8Array.from(bytes));
      return same(
        [decode(0x61, 0xff, 0x62), decode(0xe2, 0x82, 0x61), decode(0xf0, 0x9f)],
        ["a\ufffdb", "\ufffda", "\ufffd"],
      );
    },
  },
  {
    global: "TextDecoder",
    name: "a character cut by the end of a piece is whole with the next, also when strict",
    run({ TextDecoder }) {
      const have = [false, true].map((fatal) => {
        const decoder = new TextDecoder("utf-8", { fatal });
        const parts = [[0x61, 0xf0], [0x9f, 0x98], [0x80, ...EURO.slice(0, 1)], EURO.slice(1)];
        const texts = parts.map((part) => decoder.decode(Uint8Array.from(part), { stream: true }));
        return [...texts, decoder.decode()];
      });
      return same(have, Array(2).fill(["a", "", "😀", "€", ""]));
    },
  },
  {
    global: "TextDecoder",
    name: "strict, throws when the last piece ends in the middle, and can be used again",
    async run({ TextDecoder }) {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      decoder.decode(Uint8Array.from([0x61, 0xe2]), { stream: true });
      const name = await thrown(() => decoder.decode());
      return same([name, decoder.decode(ascii("ok"))], ["TypeError", "ok"]);
    },
  },
  {
    global: "TextDecoder",
    name: "leaves the byte order mark out, or in when asked",
    run({ TextDecoder }) {
      const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]);
      const split = new TextDecoder();
      const first = split.decode(bytes.subarray(0, 2), { stream: true });
      return same(
        [
          new TextDecoder().decode(bytes),
          new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes),
          first + split.decode(bytes.subarray(2)),
        ],
        ["a", "\ufeffa", "a"],
      );
    },
  },
  {
    global: "TextDecoder",
    name: "reads a buffer, a view of one, and nothing",
    run({ TextDecoder }) {
      const bytes = ascii("xabcx");
      const decoder = new TextDecoder();
      return same(
        [decoder.decode(bytes.buffer), decoder.decode(bytes.subarray(1, 4)), decoder.decode()],
        ["xabcx", "abc", ""],
      );
    },
  },
  {
    global: "Intl",
    name: "Collator puts names as a folder shows them",
    run({ Intl }) {
      // As `compareNames` (contract/src/folder/names.ts): files are named and placed by it.
      const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
      const names = [
        "b",
        "Note 10",
        "a",
        "note 2",
        "B",
        "Émile",
        "eve",
        "Zoë",
        "_x",
        "1",
        "日本",
        "Ångström",
      ];
      const sorted = names.sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
      const pairs = [
        collator.compare("a", "A"),
        collator.compare("e", "É"),
        collator.compare("a2", "a10"),
      ];
      return same(
        [sorted, pairs.map(Math.sign)],
        [
          [
            "_x",
            "1",
            "a",
            "Ångström",
            "B",
            "b",
            "Émile",
            "eve",
            "note 2",
            "Note 10",
            "Zoë",
            "日本",
          ],
          [0, 0, -1],
        ],
      );
    },
  },
  {
    global: "Intl",
    name: "tells the time in a named zone, before and after its clocks change",
    run({ Intl }) {
      // As `localTime` (contract/src/dates.ts): the days of created and updated times are read by it.
      const clock = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour12: false,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
      const parts = (at: number) => clock.format(at).match(/\d+/g)!.map(Number);
      return same(
        [
          parts(Date.UTC(2026, 2, 8, 6, 59, 59)),
          parts(Date.UTC(2026, 2, 8, 7)),
          typeof new Intl.DateTimeFormat().resolvedOptions().timeZone,
        ],
        [[3, 8, 2026, 1, 59, 59], [3, 8, 2026, 3, 0, 0], "string"],
      );
    },
  },
  {
    global: "Intl",
    name: "writes numbers and days as English does",
    run() {
      const day = new Date(Date.UTC(2027, 0, 4));
      return same(
        [
          (1234567.891).toLocaleString("en-US"),
          (0.256).toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 }),
          (1234.5).toLocaleString("en-US", { style: "currency", currency: "EUR" }),
          day.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
          day.toLocaleDateString("en-US", {
            weekday: "short",
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          }),
        ],
        ["1,234,567.891", "25.6%", "€1,234.50", "January 2027", "Mon, Jan 4"],
      );
    },
  },
];
