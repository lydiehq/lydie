// A cloud workspace and a share page show remote images only through the core's image proxy
// (`useImageUrl`). This narrows the page's policy to match, so an image drawn some other way does
// not load at all rather than tell its host who looked. Folder and browser workspaces keep the
// header's policy: their remote images load directly.
export function imagePolicy(apiUrl: string): string {
  return `img-src 'self' data: blob: ${new URL(apiUrl).origin}`;
}

type Head = Pick<Document, "createElement" | "querySelector"> & { head: HTMLElement };

// Policies only add up, so once set it holds for the page's life, which is one workspace's.
export function restrictImages(doc: Head, apiUrl: string): void {
  if (doc.querySelector("meta[data-image-policy]")) return;
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = imagePolicy(apiUrl);
  meta.dataset.imagePolicy = "";
  doc.head.prepend(meta);
}
