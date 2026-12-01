// `@lydie/plugin-api/templates`: a workspace template's pages (`TEMPLATES` in the main entry lists
// them). Its own entry, so a plugin loads them only when it shows one.
export { templateBundle } from "@lydie/contract/templates";
export type { TemplateBundle, TemplateDatabase, TemplatePage } from "@lydie/contract";
