import { createContext, use, useEffect, useState } from "react";

// How the app turns an image address from someone's content (a page, a property, a profile) into
// what `src` gets: in a cloud workspace a remote image goes through the server, so the viewer's
// browser never contacts the image's host. `@lydie/plugin-api` provides it from the backend.
export type ImageLoader = {
  // The URL when it is known right away (undefined: ask `load`).
  peek(src: string): string | null | undefined;
  // Hands the URL (null: nothing to show) to `onUrl`; the returned function cancels.
  load(src: string, onUrl: (url: string | null) => void): () => void;
};

export const ImageLoaderContext = createContext<ImageLoader | null>(null);

// The `src` for an image from content, or null while it loads or when it cannot be shown.
// Without a loader above (stand-alone UI) the address is used as is.
export function useImageUrl(src: string | null | undefined): string | null {
  return useImageUrlOrPending(src) ?? null;
}

// As `useImageUrl`, but undefined while the URL is on its way, so a placeholder can tell waiting
// from nothing to show.
export function useImageUrlOrPending(src: string | null | undefined): string | null | undefined {
  const loader = use(ImageLoaderContext);
  const [made, setMade] = useState<{ src: string; url: string | null } | null>(null);
  const known = src && loader ? loader.peek(src) : undefined;
  useEffect(() => {
    if (!src || !loader || known !== undefined) return;
    return loader.load(src, (url) => setMade({ src, url }));
  }, [loader, src, known]);
  if (!src) return null;
  if (!loader) return src;
  if (known !== undefined) return known;
  return made?.src === src ? made.url : undefined;
}
