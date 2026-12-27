import { useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef } from "react";

import { alertFailure } from "@/components/alert-failure";
import { useOpenPage } from "@/components/use-open-page";
import { newPageInSection } from "@/core/page-actions";
import { useCore } from "@/core/react";

// Where the widgets and the app icon's "New note" lead: makes a page and gives its place to it.
export default function CaptureNewScreen() {
  const core = useCore();
  const router = useRouter();
  const { hrefOf } = useOpenPage();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Home, which hides it otherwise, is under this screen.
    SplashScreen.hide();
    newPageInSection(core, null).then(
      (id) => router.replace(hrefOf(id, { isNew: true })),
      (error: unknown) => {
        alertFailure("Could not make a page")(error);
        router.dismissTo("/");
      },
    );
  }, [core, router, hrefOf]);

  return null;
}
