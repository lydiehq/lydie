// A collection's page templates as the UI shows them: which one is the default, what the "New"
// button's menu lists, and the next `templateIds` after a change. Pure; the operations are in
// `templates.ts`.

export type TemplateRef = { id: string; title: string };

// The default in effect: the configured one if it is still a live template (a template in the
// trash is not listed, so its default is ignored until it is restored).
export function effectiveDefault(
  templates: readonly TemplateRef[],
  defaultTemplateId: string | null | undefined,
): string | null {
  if (!defaultTemplateId) return null;
  return templates.some((t) => t.id === defaultTemplateId) ? defaultTemplateId : null;
}

export function templateName(title: string): string {
  const trimmed = title.trim();
  return trimmed === "" ? "Untitled" : trimmed;
}

export type NewMenuItem =
  | { kind: "blank"; isDefault: boolean }
  | { kind: "template"; id: string; name: string; isDefault: boolean }
  | { kind: "newTemplate" }
  | { kind: "editTemplates" };

// The chevron's menu beside "New": an empty page and the templates (when there are any, so the
// one the main button does not make is a click away), then "New template" and "Edit templates…".
export function newMenuItems(
  templates: readonly TemplateRef[],
  defaultTemplateId: string | null,
): NewMenuItem[] {
  if (templates.length === 0) return [{ kind: "newTemplate" }];
  return [
    { kind: "blank", isDefault: defaultTemplateId === null },
    ...templates.map((t): NewMenuItem => ({
      kind: "template",
      id: t.id,
      name: templateName(t.title),
      isDefault: t.id === defaultTemplateId,
    })),
    { kind: "newTemplate" },
    { kind: "editTemplates" },
  ];
}

// `templateIds` with `id` added after `afterId` (or at the end). Ids of templates in the trash
// stay, so restoring one makes it a template again.
export function withTemplate(
  templateIds: readonly string[],
  id: string,
  afterId?: string,
): string[] {
  const rest = templateIds.filter((t) => t !== id);
  const at = afterId ? rest.indexOf(afterId) : -1;
  if (at === -1) return [...rest, id];
  return [...rest.slice(0, at + 1), id, ...rest.slice(at + 1)];
}

// "Bug report" → "Bug report copy", then "Bug report copy 2", … among the names taken.
export function copyName(title: string, taken: readonly string[]): string {
  const names = new Set(taken.map((t) => templateName(t).toLowerCase()));
  const base = `${templateName(title)} copy`;
  let name = base;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  return name;
}
