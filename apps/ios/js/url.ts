// `URL` as the web has it (url.spec.whatwg.org), for absolute addresses and what is relative to one. A name of a
// server in other letters stays in them: the system asks for it in its ASCII form.
const DEFAULT_PORTS: Record<string, string> = {
  "http:": "80",
  "https:": "443",
  "ws:": "80",
  "wss:": "443",
  "ftp:": "21",
};

// What is not written as it is, besides controls and everything beyond ASCII.
const IN_USER = /[ "#<>?`{}/:;=@[\\\]^|]/;
const IN_PATH = /[ "#<>?`{}^]/;
const IN_OPAQUE = /(?!)/;
const IN_QUERY = /[ "#<>]/;
const IN_WEB_QUERY = /[ "#<>']/;
const IN_HASH = /[ "<>`]/;

function encode(text: string, set: RegExp): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code > 0x1f && code < 0x7f && !set.test(char)) out += char;
    // Half a character, which has no bytes of its own.
    else if (code >= 0xd800 && code <= 0xdfff) out += "%EF%BF%BD";
    else if (code < 0x80) out += `%${code.toString(16).toUpperCase().padStart(2, "0")}`;
    else out += encodeURIComponent(char);
  }
  return out;
}

const isHere = (part: string) => /^(\.|%2e)$/i.test(part);
const isUp = (part: string) => /^(\.|%2e){2}$/i.test(part);

function withoutDots(path: string): string {
  const parts = path.split("/").slice(1);
  const kept: string[] = [];
  for (const [index, part] of parts.entries()) {
    const isLast = index === parts.length - 1;
    if (isUp(part)) kept.pop();
    else if (!isHere(part)) kept.push(part);
    if (isLast && (isUp(part) || isHere(part))) kept.push("");
  }
  return `/${kept.join("/")}`;
}

export type Address = {
  protocol: string;
  // "name:password@", or nothing.
  user: string;
  // Null where the address has no server, as `mailto:` has none.
  hostname: string | null;
  port: string;
  pathname: string;
  // With their "?" and "#", also when nothing follows it, which only `href` shows.
  search: string;
  hash: string;
};
export const shown = (part: string) => (part.length > 1 ? part : "");

const invalid = (text: string) => new TypeError(`Invalid URL: ${text}`);

function serverOf(text: string, isWeb: boolean, whole: string) {
  const at = text.lastIndexOf("@");
  const [name = "", ...password] = at < 0 ? [] : text.slice(0, at).split(":");
  const secret = password.join(":");
  const user =
    name || secret ? `${encode(name, IN_USER)}${secret ? `:${encode(secret, IN_USER)}` : ""}@` : "";
  const parts = /^(\[[0-9a-f:.]+\]|[^:]*)(?::(\d*))?$/i.exec(text.slice(at + 1));
  if (!parts || Number(parts[2] || 0) > 65_535) throw invalid(whole);
  let hostname = parts[1]!;
  if (isWeb) {
    try {
      hostname = decodeURIComponent(hostname).toLowerCase();
    } catch {
      throw invalid(whole);
    }
    if (!hostname) throw invalid(whole);
  }
  // A name that is not the web's may be anything that is written with "%".
  const refused = isWeb ? /[\0-\x20#%/<>?@[\\\]^|\x7f]/ : /[\0\t\n\r #/<>?@[\\\]^|]/;
  if (!hostname.startsWith("[") && refused.test(hostname)) throw invalid(whole);
  return { user, hostname, port: parts[2] ? String(Number(parts[2])) : "" };
}

export function parseAddress(given: string, base?: Address): Address {
  // oxlint-disable-next-line no-control-regex -- the web drops them too
  const text = given.replace(/^[\0-\x20]+|[\0-\x20]+$/g, "").replace(/[\t\n\r]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1];
  if (!scheme) {
    if (!base) throw invalid(given);
    return relativeTo(base, text, given);
  }
  const protocol = `${scheme.toLowerCase()}:`;
  const isWeb = protocol in DEFAULT_PORTS;
  const [, before, query, hash] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(text.slice(scheme.length + 1))!;
  const rest = isWeb ? before!.replaceAll("\\", "/") : before!;
  const tail = {
    search: query ? encode(query, isWeb ? IN_WEB_QUERY : IN_QUERY) : "",
    hash: hash ? `#${encode(hash.slice(1), IN_HASH)}` : "",
  };
  if (isWeb || rest.startsWith("//")) {
    // However many there are, on the web.
    const after = isWeb ? rest.replace(/^\/*/, "") : rest.slice(2);
    const slash = after.indexOf("/");
    const server = serverOf(slash < 0 ? after : after.slice(0, slash), isWeb, given);
    if (server.port === DEFAULT_PORTS[protocol]) server.port = "";
    const path = slash < 0 ? (isWeb ? "/" : "") : after.slice(slash);
    return { protocol, ...server, pathname: path && withoutDots(encode(path, IN_PATH)), ...tail };
  }
  const isPath = rest.startsWith("/");
  const pathname = isPath ? withoutDots(encode(rest, IN_PATH)) : encode(rest, IN_OPAQUE);
  return { protocol, user: "", hostname: null, port: "", pathname, ...tail };
}

function relativeTo(base: Address, text: string, given: string): Address {
  const isWeb = base.protocol in DEFAULT_PORTS;
  const path = isWeb ? text.replaceAll("\\", "/") : text;
  // It has nothing a path could be relative to.
  if (base.hostname === null && !base.pathname.startsWith("/") && !path.startsWith("#"))
    throw invalid(given);
  if (path.startsWith("//")) return parseAddress(base.protocol + path);
  const root = `${base.protocol}//${base.user}${hostOf(base)}`;
  if (path.startsWith("/")) return parseAddress(root + path);
  if (path.startsWith("?")) return parseAddress(root + base.pathname + path);
  if (path.startsWith("#") || path === "")
    return { ...base, hash: path ? `#${encode(path.slice(1), IN_HASH)}` : "" };
  return parseAddress(root + base.pathname.replace(/[^/]*$/, "") + path);
}

export const hostOf = ({ hostname, port }: Address) => `${hostname ?? ""}${port ? `:${port}` : ""}`;

export const hrefOf = (address: Address) =>
  `${address.protocol}${address.hostname === null ? "" : `//${address.user}${hostOf(address)}`}${address.pathname}${address.search}${address.hash}`;
