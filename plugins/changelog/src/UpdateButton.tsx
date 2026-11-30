import { useApp } from "@lydie/plugin-api";
import { ArrowRightUpRegular, Button, LinkButton, Refresh2Regular } from "@lydie/plugin-api/ui";
import { useSyncExternalStore } from "react";

import type { OfferStore } from "./update-offer.ts";

const PILL = "text-gray-700";

// The sidebar footer's update pill, after the "?": "Restart to update" once a new version is
// downloaded, or, for a build that cannot install it (unsigned macOS), a link to the release.
// Nothing otherwise.
export function updateButton(store: OfferStore) {
  return function UpdateButton() {
    const app = useApp();
    const offer = useSyncExternalStore(store.subscribe, store.get);
    if (!offer) return null;

    if (offer.kind === "restart") {
      return (
        <Button
          variant="secondary"
          size="xs"
          className={PILL}
          tooltip={`Lydie ${offer.version} is ready. Restart to install it.`}
          tooltipOptions={{ placement: "top", offset: 8 }}
          data-testid="update-restart"
          onPress={() => app.updater?.restartToUpdate()}
        >
          <Refresh2Regular data-icon="inline-start" />
          Restart to update
        </Button>
      );
    }

    return (
      <LinkButton
        variant="secondary"
        size="xs"
        className={PILL}
        href={offer.releaseUrl}
        target="_blank"
        rel="noreferrer"
        data-version={offer.version}
        data-testid="update-download"
      >
        Update available
        <ArrowRightUpRegular data-icon="inline-end" />
      </LinkButton>
    );
  };
}
