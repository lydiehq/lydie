// The toolbar button is the bare mark: black, or white on a dark toolbar. An extension's icon
// cannot follow the colour scheme by itself and a service worker cannot ask for it, so an
// offscreen page watches it (src/offscreen.ts) and tells the service worker (src/background.ts).
export type SchemeMessage = { type: "scheme"; dark: boolean };

export function isSchemeMessage(message: unknown): message is SchemeMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "scheme" &&
    "dark" in message &&
    typeof message.dark === "boolean"
  );
}

export function toolbarIcon(dark: boolean): Record<string, string> {
  const mark = dark ? "mark-white" : "mark-black";
  return { 16: `icons/${mark}-16.png`, 32: `icons/${mark}-32.png` };
}
