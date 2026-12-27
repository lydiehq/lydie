import type { PageHeadEffect } from "@lydie/contract/screens";
import { useRouter } from "expo-router";

import { feel, useEffects } from "@/components/effects";
import { usePropertyEffects } from "@/components/property/use-property-effects";
import { useOpenPage } from "@/components/use-open-page";
import { usePageHead } from "@/core/page-hooks";

// What stands over a page's text, with what it asks for done.
export function useHead(id: string) {
  const router = useRouter();
  const { open } = useOpenPage();
  const performLine = usePropertyEffects();
  const { state, screen } = usePageHead(id);
  const perform = (effect: PageHeadEffect) => {
    switch (effect.type) {
      case "showProperties":
        router.push({ pathname: "/properties", params: { page: effect.page } });
        return;
      case "openMenu":
        router.push({ pathname: "/page-menu", params: { page: effect.page } });
        return;
      case "openPage":
        open(effect.page, { isNew: effect.isNew });
        return;
      case "haptic":
        feel(effect);
        return;
      default:
        performLine(effect);
    }
  };
  useEffects(screen, perform);
  return { state, dispatch: screen.dispatch };
}
