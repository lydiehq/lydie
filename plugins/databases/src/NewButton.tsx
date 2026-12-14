// The toolbar's "New": the main part makes a page (from the default template, if one is set), the
// chevron beside it opens the collection's templates (saying what they are while there are none). "Edit templates…" lists them to open, rename,
// duplicate, delete or make the default.
import { useApp, useBackend, useQuerySelect, useTab } from "@lydie/plugin-api";
import { isSheet } from "@lydie/plugin-api/databases";
import {
  AddRegular,
  Button,
  DownRegular,
  Edit2Regular,
  FileRegular,
  Input,
  Menu,
  MenuItem,
  MenuSection,
  MenuSeparator,
  MenuTrigger,
  More1Regular,
} from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";

import { useViewContext } from "./context.tsx";
import { notifyError } from "./notify.ts";
import { newMenuItems, templateName } from "./templates-model.ts";
import type { TemplateRef } from "./templates-model.ts";
import { createTemplate, deleteTemplate, renameTemplate, setDefaultTemplate } from "./templates.ts";
import { AnchoredPopover, MenuButtonItem, PanelSection } from "./ui.tsx";

const DEFAULT_MARK = <span className="ml-auto pl-3 text-xs text-gray-500">Default</span>;

export function NewButton({ onNew }: { onNew: (templateId?: string | null) => void }) {
  const { definition, templates, defaultTemplateId } = useViewContext();
  const { create } = useTemplateActions();
  const title = useCollectionTitle(definition.database.id);
  const [editing, setEditing] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  // A sheet's rows have no page to make a template of.
  if (isSheet(definition.database.config)) {
    return (
      <Button size="sm" className="ml-1" onPress={() => onNew()}>
        New
      </Button>
    );
  }
  const items = newMenuItems(templates, defaultTemplateId);
  const pages = items.filter((i) => i.kind === "blank" || i.kind === "template");
  return (
    <div ref={group} className="ml-1 flex shrink-0">
      <Button size="sm" className="rounded-r-none pr-2" onPress={() => onNew()}>
        New
      </Button>
      <MenuTrigger>
        <Button
          size="sm"
          aria-label="Templates"
          tooltip="Templates"
          className="rounded-l-none border-l-surface/20 px-1"
        >
          <DownRegular aria-hidden className="size-3.5" />
        </Button>
        <Menu placement="bottom end" popoverClassName="w-64">
          <MenuSection
            title={`Templates for ${title}`}
            description={
              pages.length === 0
                ? "Create a reusable page template for this collection."
                : undefined
            }
          >
            {pages.map((item) =>
              item.kind === "blank" ? (
                <MenuItem
                  key="blank"
                  id="blank"
                  textValue="Empty page"
                  icon={<FileRegular />}
                  onAction={() => onNew(null)}
                >
                  Empty page
                  {item.isDefault && DEFAULT_MARK}
                </MenuItem>
              ) : (
                <MenuItem
                  key={item.id}
                  id={item.id}
                  textValue={item.name}
                  icon={<FileRegular />}
                  onAction={() => onNew(item.id)}
                >
                  <span className="truncate">{item.name}</span>
                  {item.isDefault && DEFAULT_MARK}
                </MenuItem>
              ),
            )}
          </MenuSection>
          <MenuSeparator />
          <MenuItem id="new-template" icon={<AddRegular />} onAction={() => create()}>
            New template
          </MenuItem>
          {pages.length > 0 && (
            <MenuItem id="edit-templates" icon={<Edit2Regular />} onAction={() => setEditing(true)}>
              Edit templates…
            </MenuItem>
          )}
        </Menu>
      </MenuTrigger>
      {editing && (
        <AnchoredPopover
          anchor={group}
          label="Edit templates"
          placement="bottom end"
          onClose={() => setEditing(false)}
        >
          <EditTemplates close={() => setEditing(false)} />
        </AnchoredPopover>
      )}
    </div>
  );
}

function useCollectionTitle(id: string): string {
  return useQuerySelect("doc.get", { id }, (s) => templateName(s.data[0]?.document.title ?? ""));
}

// The template operations with the tab's undo history and a notice when one fails.
function useTemplateActions() {
  const app = useApp();
  const backend = useBackend();
  const tabId = useTab()?.id ?? null;
  const { databaseId, templates, peekRow } = useViewContext();
  const options = () => ({ scope: tabId ?? app.historyScope() });
  const run = (title: string, work: Promise<void>) => {
    void work.catch(notifyError(app, title));
  };
  return {
    open: peekRow,
    create: () =>
      run(
        "Could not create the template",
        createTemplate(backend, databaseId, options()).then(peekRow),
      ),
    duplicate: (from: string) =>
      run(
        "Could not duplicate the template",
        createTemplate(backend, databaseId, { ...options(), from, templates }).then(() => {}),
      ),
    rename: (id: string, title: string) =>
      run("Could not rename the template", renameTemplate(backend, id, title, options())),
    setDefault: (id: string | null) =>
      run(
        "Could not change the default template",
        setDefaultTemplate(backend, databaseId, id, options()),
      ),
    remove: (id: string) =>
      run("Could not delete the template", deleteTemplate(backend, databaseId, id, options())),
  };
}

function EditTemplates({ close }: { close: () => void }) {
  const { definition, templates, defaultTemplateId } = useViewContext();
  const actions = useTemplateActions();
  const title = useCollectionTitle(definition.database.id);
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <div className="w-72" data-testid="edit-templates">
      <PanelSection title={`Templates for ${title}`}>
        {templates.length === 0 && (
          <p className="px-2 py-1.5 text-sm text-gray-500">No templates yet</p>
        )}
        {templates.map((template) =>
          renaming === template.id ? (
            <RenameField
              key={template.id}
              template={template}
              onDone={(name) => {
                setRenaming(null);
                if (name && name !== template.title) actions.rename(template.id, name);
              }}
            />
          ) : (
            <TemplateRow
              key={template.id}
              template={template}
              isDefault={template.id === defaultTemplateId}
              onOpen={() => {
                close();
                actions.open(template.id);
              }}
              onRename={() => setRenaming(template.id)}
              onDuplicate={() => actions.duplicate(template.id)}
              onDefault={(on) => actions.setDefault(on ? template.id : null)}
              onDelete={() => actions.remove(template.id)}
            />
          ),
        )}
      </PanelSection>
      <div className="border-t border-gray-100">
        <PanelSection>
          <MenuButtonItem
            onPress={() => {
              close();
              actions.create();
            }}
          >
            <AddRegular aria-hidden className="size-4 text-gray-500" />
            New template
          </MenuButtonItem>
        </PanelSection>
      </div>
    </div>
  );
}

function TemplateRow({
  template,
  isDefault,
  onOpen,
  onRename,
  onDuplicate,
  onDefault,
  onDelete,
}: {
  template: TemplateRef;
  isDefault: boolean;
  onOpen: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDefault: (on: boolean) => void;
  onDelete: () => void;
}) {
  const name = templateName(template.title);
  return (
    <div className="flex items-center gap-0.5">
      <div className="min-w-0 flex-1">
        <MenuButtonItem onPress={onOpen}>
          <FileRegular aria-hidden className="size-4 shrink-0 text-gray-500" />
          <span className="truncate">{name}</span>
          {isDefault && DEFAULT_MARK}
        </MenuButtonItem>
      </div>
      <MenuTrigger>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Options for ${name}`}
          className="text-gray-500"
        >
          <More1Regular aria-hidden />
        </Button>
        <Menu placement="bottom end" popoverClassName="min-w-44">
          <MenuItem onAction={onOpen}>Open</MenuItem>
          <MenuItem onAction={onRename}>Rename</MenuItem>
          <MenuItem onAction={onDuplicate}>Duplicate</MenuItem>
          <MenuItem onAction={() => onDefault(!isDefault)}>
            {isDefault ? "Remove as default" : "Set as default"}
          </MenuItem>
          <MenuSeparator />
          <MenuItem danger onAction={onDelete}>
            Delete
          </MenuItem>
        </Menu>
      </MenuTrigger>
    </div>
  );
}

// Saved on Enter or when the field is left; Escape keeps the name.
function RenameField({
  template,
  onDone,
}: {
  template: TemplateRef;
  onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(template.title);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  return (
    <div className="p-0.5">
      <Input
        size="sm"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- "Rename" was just chosen
        autoFocus
        aria-label="Template name"
        className="w-full"
        value={name}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => finish(name.trim())}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          // Escape leaves the field, not the list.
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === "Enter" ? name.trim() : null);
        }}
      />
    </div>
  );
}
