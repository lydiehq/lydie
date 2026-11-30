// The import suggestions under the title of the workspace's Getting started page, the page a new
// workspace opens on. Other pages get nothing.
import { gettingStartedId, useApp } from "@lydie/plugin-api";
import type { DocumentSlotProps } from "@lydie/plugin-api";

import { ImportSuggestions } from "./ImportSuggestions.tsx";

export function WelcomeImports({ docId }: DocumentSlotProps) {
  const app = useApp();
  if (docId !== gettingStartedId(app.workspace.workspaceId)) return null;
  return <ImportSuggestions variant="page" />;
}
