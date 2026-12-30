import { same, thrown } from "./case.ts";
import type { HostCase } from "./case.ts";

// What the app takes apart: its servers, its own links, and whatever a person saved or pasted.
const ADDRESSES: [string, string, string, string, string, string][] = [
  // As given, then href, protocol, host, hostname, pathname.
  [
    "https://API.Lydie.co:443/v1?x=1#top",
    "https://api.lydie.co/v1?x=1#top",
    "https:",
    "api.lydie.co",
    "api.lydie.co",
    "/v1",
  ],
  ["http://localhost:4100", "http://localhost:4100/", "http:", "localhost:4100", "localhost", "/"],
  [
    "lydie://auth/callback?login=abc",
    "lydie://auth/callback?login=abc",
    "lydie:",
    "auth",
    "auth",
    "/callback",
  ],
  ["lydie://capture-new", "lydie://capture-new", "lydie:", "capture-new", "capture-new", ""],
  [
    "https://example.com/a b/ø?q=a b",
    "https://example.com/a%20b/%C3%B8?q=a%20b",
    "https:",
    "example.com",
    "example.com",
    "/a%20b/%C3%B8",
  ],
  [
    "https://example.com/a/../b/./c",
    "https://example.com/b/c",
    "https:",
    "example.com",
    "example.com",
    "/b/c",
  ],
  [
    "https://me:pw@example.com:8443/",
    "https://me:pw@example.com:8443/",
    "https:",
    "example.com:8443",
    "example.com",
    "/",
  ],
  ["http://[::1]:3000/x", "http://[::1]:3000/x", "http:", "[::1]:3000", "[::1]", "/x"],
  [
    "  https://example.com/x\n",
    "https://example.com/x",
    "https:",
    "example.com",
    "example.com",
    "/x",
  ],
  ["mailto:maya@example.com", "mailto:maya@example.com", "mailto:", "", "", "maya@example.com"],
];

export const addresses: HostCase[] = [
  ...ADDRESSES.map(([address, ...want]): HostCase => ({
    global: "URL",
    name: `takes apart ${JSON.stringify(address)}`,
    run({ URL }) {
      const { href, protocol, host, hostname, pathname } = new URL(address);
      return same([href, protocol, host, hostname, pathname], want);
    },
  })),
  {
    global: "URL",
    name: "throws for what is no address",
    async run({ URL }) {
      const names: [string, string | null][] = [];
      for (const text of ["", "notes", "/v1/x", "//example.com", "https://"])
        names.push([text, await thrown(() => new URL(text))]);
      return same(
        names.filter(([, name]) => name !== "TypeError"),
        [],
      );
    },
  },
  {
    global: "URL",
    name: "reads its query, and writes it as it is changed",
    run({ URL }) {
      const url = new URL("lydie://auth/callback?login=a%2Bb+c&state=1&login_error=");
      const { searchParams } = url;
      const read = ["login", "state", "login_error", "none"].map((name) => searchParams.get(name));
      searchParams.set("state", "ø & ü=1");
      searchParams.delete("login");
      searchParams.set("new", "x");
      return same(
        [read, url.href, `${url}`],
        [
          ["a+b c", "1", "", null],
          ...Array(2).fill("lydie://auth/callback?state=%C3%B8+%26+%C3%BC%3D1&login_error=&new=x"),
        ],
      );
    },
  },
  {
    global: "URL",
    name: "of another is a copy, and loses its last parameter with the question mark",
    run({ URL }) {
      const url = new URL("https://lydie.co/app?login=x");
      const clean = new URL(url);
      clean.searchParams.delete("login");
      return same(
        [clean.toString(), url.href],
        ["https://lydie.co/app", "https://lydie.co/app?login=x"],
      );
    },
  },
  {
    global: "URL",
    name: "a query that is not well encoded is read as it stands",
    run({ URL }) {
      return same(new URL("https://example.com/?a=100%&b=%zz").searchParams.get("a"), "100%");
    },
  },
  {
    global: "URLSearchParams",
    name: "writes a record in its order, as a form",
    run({ URLSearchParams }) {
      const query = new URLSearchParams({ query: "a b&c=ø", limit: "20", rest: "*-._~'()!" });
      query.set("limit", "5");
      return same(
        [query.toString(), new URLSearchParams().toString()],
        ["query=a+b%26c%3D%C3%B8&limit=5&rest=*-._%7E%27%28%29%21", ""],
      );
    },
  },
];
