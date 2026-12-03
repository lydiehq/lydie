// On a page that is a collection's template: a line above its title that says so, with the default
// switch and "Done", which goes back to the collection (or closes the panel the template is in).
import {
  pageColumnClass,
  pageFullWidthOf,
  useApp,
  useBackend,
  useQuerySelect,
  useTab,
  useWorkspace,
} from "@lydie/plugin-api";
import type { DocumentSlotProps } from "@lydie/plugin-api";
import { Button, CheckRegular } from "@lydie/plugin-api/ui";

import { usePeek } from "./peek.ts";
import { templateName } from "./templates-model.ts";
import { setDefaultTemplate } from "./templates.ts";

export function TemplateBanner({ docId }: DocumentSlotProps) {
  const app = useApp();
  const backend = useBackend();
  const workspace = useWorkspace();
  const tabId = useTab()?.id ?? null;
  const peek = usePeek();
  // The list every page icon already watches, so an ordinary page costs no query of its own.
  const collection = useQuerySelect(
    "database.list",
    { workspaceId: workspace.workspaceId },
    (s) => s.data.find((d) => d.config.templateIds.includes(docId)) ?? null,
  );
  const fullWidth = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    pageFullWidthOf(s.data[0]?.document.properties),
  );
  if (!collection) return null;
  const isDefault = collection.config.defaultTemplateId === docId;
  const inPanel = peek?.docId === docId;
  return (
    // On a page with a cover the page's bar lies over the content: keep clear of it.
    <div
      className={`${pageColumnClass(fullWidth)} shrink-0 pt-[calc(var(--page-bar-overlay,0px)+0.5rem)] pb-2`}
    >
      <div
        role="note"
        data-testid="template-banner"
        className="flex items-center gap-1 rounded-lg bg-gray-950/[0.035] py-1 pr-1 pl-3 text-xs text-gray-600"
      >
        <span className="min-w-0 flex-1 truncate">
          Template for{" "}
          <span className="font-medium text-gray-900">{templateName(collection.title)}</span>
        </span>
        <Button
          variant="ghost"
          size="xs"
          aria-pressed={isDefault}
          tooltip={isDefault ? "New pages start from this template" : undefined}
          onPress={() => {
            void setDefaultTemplate(backend, collection.id, isDefault ? null : docId, {
              scope: tabId && !inPanel ? tabId : app.historyScope(),
            }).catch((error: unknown) =>
              app.notify({
                title: "Could not change the default template",
                description: error instanceof Error ? error.message : String(error),
                kind: "error",
              }),
            );
          }}
        >
          {isDefault && <CheckRegular aria-hidden data-icon="inline-start" />}
          {isDefault ? "Default" : "Set as default"}
        </Button>
        <Button
          variant="secondary"
          size="xs"
          onPress={() => (inPanel ? peek.close() : app.openDoc(collection.id))}
        >
          Done
        </Button>
      </div>
    </div>
  );
}
