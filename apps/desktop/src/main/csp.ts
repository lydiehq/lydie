import { CONNECTOR_ORIGINS } from "../../../web/csp.ts";

// Where the page itself connects. The rest (sign-in, sync, uploads, feeds, updates, publishing,
// agents) is the main process's, which this policy does not cover.
export function connectSources(apiUrl: string): string[] {
  const api = new URL(apiUrl);
  return [
    "'self'",
    // Attachments that are not on this device yet: signed links on the API.
    api.origin,
    ...collabSources(api),
    ...CONNECTOR_ORIGINS,
  ];
}

function collabSources(api: URL): string[] {
  if (api.origin === "https://api.lydie.co") return ["wss://collab.lydie.co"];
  // Another core says where its collab server is only with each token.
  return api.protocol === "http:" ? ["ws:", "wss:"] : ["wss:"];
}

// Production policy for the bundled renderer.
export function productionCsp(apiUrl: string): string {
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval' is for SQLite/WASM.
    "script-src 'self' 'wasm-unsafe-eval'",
    // ProseMirror and react-aria set inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob: https:",
    `connect-src ${connectSources(apiUrl).join(" ")}`,
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

// Vite's dev server needs inline scripts (React Refresh preamble) and its HMR websocket.
export const DEVELOPMENT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' ws: http://localhost:* https: wss:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");
