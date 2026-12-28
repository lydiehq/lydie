// A copy of the page to read from, with every open shadow root written into the light DOM where
// the browser shows it (slots filled with what was assigned to them). cloneNode leaves shadow
// roots behind, and sites built from web components (MDN's code examples) keep their content
// there. The copy belongs to no window: nothing in it loads or runs, and the page is untouched.
export function snapshotDocument(doc: Document): Document {
  const copy = doc.cloneNode(true) as Document;
  const live = [...doc.querySelectorAll("*")];
  const hosts = live.filter((el) => el.shadowRoot);
  if (hosts.length === 0) return copy;
  const copied = [...copy.querySelectorAll("*")];
  if (copied.length !== live.length) return copy;
  const counterpart = new Map<Node, Node>();
  live.forEach((el, i) => counterpart.set(el, copied[i]!));
  // Innermost first, so a host's slotted children are already flattened when it is.
  for (const host of hosts.reverse()) {
    const target = counterpart.get(host) as Element;
    const shadow = host.shadowRoot!;
    target.replaceChildren(
      ...[...shadow.childNodes].flatMap((node) => flatten(node, copy, counterpart)),
    );
  }
  return copy;
}

function flatten(node: Node, doc: Document, counterpart: Map<Node, Node>): Node[] {
  if (node.nodeType === Node.TEXT_NODE) return [doc.importNode(node, false)];
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const el = node as Element;
  if (el.localName === "slot") return slotted(el as HTMLSlotElement, doc, counterpart);
  // A component's own styles: what they hide is not known here, and Defuddle drops them anyway.
  if (el.localName === "style" || el.localName === "script") return [];
  const copy = doc.importNode(el, false);
  const children = el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes;
  for (const child of children) copy.append(...flatten(child, doc, counterpart));
  return [copy];
}

function slotted(slot: HTMLSlotElement, doc: Document, counterpart: Map<Node, Node>): Node[] {
  const assigned = typeof slot.assignedNodes === "function" ? slot.assignedNodes() : [];
  const nodes = assigned.length > 0 ? assigned : [...slot.childNodes];
  return nodes.flatMap((node) => {
    const copied = counterpart.get(node);
    return copied ? [copied] : flatten(node, doc, counterpart);
  });
}
