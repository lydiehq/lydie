import { PanelApp } from "@lydie/app";
import type { Host } from "@lydie/app";
import { getInjectedPlatform } from "@lydie/platform";
import { useEffect, useState } from "react";

import { removeBootShell } from "./boot-shell.ts";
import { bootOnce } from "./boot.ts";

// The desktop's quick-capture panel: the workspace opens as in any window, and only the open
// overlay shows. The shell shows the window once there is something in it, so a workspace that
// cannot open here (no folder, signed out) leaves it hidden.
export function PanelWindow() {
  const [host, setHost] = useState<Host | null>(null);
  useEffect(() => {
    removeBootShell();
    let live = true;
    bootOnce().then(
      (booted) => {
        if (live) setHost(booted);
      },
      (error: unknown) => {
        console.error(error);
        getInjectedPlatform()?.windows.close();
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return host ? <PanelApp host={host} /> : null;
}
