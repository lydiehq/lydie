// Parameters that only say where a click came from. Anything else in a query may be what the link
// is (a search, a page number), so only these are dropped.
const TRACKING =
  /^(?:utm_\w+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|__s)$/i;

export function absoluteUrl(value: string, base: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return withoutTracking(new URL(trimmed, base).toString());
  } catch {
    return trimmed;
  }
}

export function withoutTracking(value: string): string {
  if (!value.includes("?")) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  const keys = [...url.searchParams.keys()].filter((key) => TRACKING.test(key));
  if (keys.length === 0) return value;
  for (const key of keys) url.searchParams.delete(key);
  return url.toString();
}

// Same-page links ("#section") are left to Defuddle, which needs them to find footnotes.
export function resolveLinks(root: ParentNode, base: string): void {
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") ?? "";
    if (href.startsWith("#")) continue;
    a.setAttribute("href", absoluteUrl(href, base));
  }
}

// After extraction: a same-page link whose target is not in the clip (a heading's anchor, whose id
// Defuddle drops) points back at the page instead; footnote links, whose targets came along, stay.
export function resolveFragmentLinks(root: ParentNode, base: string): void {
  const ids = new Set<string>();
  for (const el of root.querySelectorAll("[id]")) ids.add(el.id);
  for (const a of root.querySelectorAll('a[href^="#"]')) {
    const href = a.getAttribute("href") ?? "";
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the raw fragment.
    }
    if (id && ids.has(id)) continue;
    a.setAttribute("href", id ? absoluteUrl(href, base) : (base.split("#")[0] ?? base));
  }
}
