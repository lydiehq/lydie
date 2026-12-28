// Apart from `hosted.ts`, so the entry (`early.ts`) can read them without the hosted code.

// Where the hosted API is. A relative value (e.g. "/__core") is resolved against the page, so a
// same-origin proxy works.
export function apiUrl(): string {
  const raw = (import.meta.env.VITE_LYDIE_API_URL as string | undefined) ?? "http://localhost:4100";
  return new URL(raw, window.location.href).toString().replace(/\/+$/, "");
}

// `platform.secrets` in a browser: localStorage under this prefix.
export const secretKey = (key: string) => `lydie:secret:${key}`;
