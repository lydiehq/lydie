import { expect, test } from "bun:test";

import { hostOf, hrefOf, parseAddress, shown } from "./url.ts";

// What Bun's own `URL`, which is a browser's, says of the same address.
const web = (address: string, base?: string) => {
  try {
    const { href, protocol, host, hostname, port, pathname, search, hash } = new URL(address, base);
    return { href, protocol, host, hostname, port, pathname, search, hash };
  } catch {
    return null;
  }
};
const ours = (address: string, base?: string) => {
  try {
    const at = parseAddress(address, base === undefined ? undefined : parseAddress(base));
    const { protocol, hostname, port, pathname, search, hash } = at;
    return {
      href: hrefOf(at),
      protocol,
      host: hostOf(at),
      hostname: hostname ?? "",
      port,
      pathname,
      search: shown(search),
      hash: shown(hash),
    };
  } catch {
    return null;
  }
};

const PARTS = {
  scheme: ["http:", "https:", "HTTPS:", "wss:", "lydie:", "mailto:", "", "1a:"],
  slashes: ["//", "//", "//", "/", "", "///", "\\\\"],
  server: [
    "example.com",
    "Example.COM:443",
    "a.b:80",
    "localhost:4100",
    "me:p@w@example.com",
    "me@example.com:",
    "[::1]:3000",
    "",
    "a b",
    "a:99999",
    "a:x",
    "a%2Db",
    "a%",
  ],
  path: [
    "",
    "/",
    "/a b/ø",
    "/a/../b/./c",
    "/../x",
    "/a/..",
    "/%2e%2E/y",
    "/a//b/",
    "/`{}|^\"'",
    "/😀\ud800",
  ],
  query: ["", "?", "?a=1&b=ø 'x'\"<>", "?a=%", "?x#y?z"],
  hash: ["", "#", "#top `x` ø", "#a#b"],
};

test("addresses are taken apart as the web does", () => {
  // The same ones each time.
  let seed = 7;
  const pick = (from: string[]) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return from[seed % from.length]!;
  };
  for (let i = 0; i < 20_000; i++) {
    const address = Object.values(PARTS).map(pick).join("");
    // A server's name in other letters: the system writes it in ASCII, and `URL` here does not.
    if (/^\w+:[/\\]*(😀|\/😀)/.test(address)) continue;
    // WebKit ends these with a "/", which the specification does not.
    if (/^(lydie|mailto):\/\/[^/]*@[^/]*$/.test(address)) continue;
    expect({ address, is: ours(address) }).toEqual({ address, is: web(address) });
  }
});

test("and what is relative to one", () => {
  const bases = ["https://a.co/b/c?d#e", "lydie://auth/x", "https://a.co", "mailto:a@b.co"];
  const given = ["x", "/x", "../x", "./", "?q", "#h", "", "//b.co/y", "x/../y", "http://z", " /s "];
  for (const base of bases)
    for (const address of given)
      expect({ base, address, is: ours(address, base) }).toEqual({
        base,
        address,
        is: web(address, base),
      });
});
