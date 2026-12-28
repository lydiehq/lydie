// Rules for `Platform.net` (types.ts): what a shell may fetch on the page's behalf.

// The largest body `net.getText` returns; a longer one fails with `too-large`.
export const NET_MAX_BYTES = 5 * 1024 * 1024;

// Whether `url` is an https address on the public internet: not this computer, not the local
// network, not a bare IP in a private or reserved range. Names that resolve to such addresses are
// the shell's to refuse after the lookup; this is the check that needs no network.
export function isPublicHttpsUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || /^https:\/\/[^/?#]*@/.test(parsed.href)) return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host.includes(".") && !host.includes(":")) return false; // "localhost", "intranet"
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  if (host.endsWith(".internal") || host.endsWith(".home.arpa")) return false;
  return !isPrivateAddress(host);
}

// IPv4 and IPv6 literals in loopback, private, link-local, CGNAT and unspecified ranges.
export function isPrivateAddress(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (!host.includes(":")) return false;
  const h = host.toLowerCase();
  if (h === "::" || h === "::1") return true;
  // IPv4-mapped, as written ("::ffff:127.0.0.1") or as URL normalises it ("::ffff:7f00:1").
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  if (mapped) return isPrivateAddress(mapped[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hex) {
    const [hi, lo] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return /^(fc|fd|fe8|fe9|fea|feb)/.test(h);
}
