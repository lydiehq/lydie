import { PlatformProvider } from "@lydie/platform/react";
import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import type { Host } from "../host/host.ts";
import { HostInternalContext } from "./context.ts";
import { Confirms, Overlays } from "./Overlays.tsx";

// The app in a window that is one overlay (`platform.panel`, the desktop's quick-capture panel):
// it shows the open overlay and nothing else, as tall as the overlay, and the window hides when
// the overlay closes. The shell opens an overlay by sending its command as a menu action.
const MENU_ROOM = 260;

export function PanelApp({ host }: { host: Host }) {
  const overlay = useSyncExternalStore(host.overlay.subscribe, host.overlay.get);
  const open = overlay !== null;
  const content = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      host.platform.menus.onAction((id) => {
        if (host.app.commands().some((c) => c.id === id)) void host.app.runCommand(id);
      }),
    [host],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const current = host.overlay.get();
      if (event.key === "Escape" && !event.defaultPrevented && current) {
        host.app.overlays.close(current.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [host]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) host.platform.windows.close();
    wasOpen.current = open;
  }, [host, open]);

  useLayoutEffect(() => {
    const element = content.current;
    const panel = host.platform.panel;
    if (!open || !element || !panel) return;
    // A menu under the caret (`@`) floats outside the content: the window makes room for it.
    const report = () =>
      panel.setHeight(
        Math.ceil(element.getBoundingClientRect().height) +
          (document.querySelector("[data-lydie-suggestion]") ? MENU_ROOM : 0),
      );
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    const menus = new MutationObserver(report);
    menus.observe(document.body, { childList: true });
    return () => {
      observer.disconnect();
      menus.disconnect();
    };
  }, [host, open]);

  return (
    <PlatformProvider platform={host.platform}>
      <BackendProvider backend={host.backend}>
        <HostProvider host={host.bridge}>
          <HostInternalContext value={host}>
            <div ref={content} className="bg-elevated text-gray-900" data-testid="panel">
              <Overlays />
            </div>
            <Confirms />
          </HostInternalContext>
        </HostProvider>
      </BackendProvider>
    </PlatformProvider>
  );
}
