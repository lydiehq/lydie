// `@lydie/contract/templates`: the templates' pages (`templates.ts` says what a template is). Kept
// out of the main entry point, so loading the contract does not load every template; the
// runtime's `template.install` imports it on first use.
import { TEMPLATE_BUNDLES } from "../generated/templates.ts";
import type { TemplateBundle } from "./templates.ts";

export function templateBundle(slug: string): TemplateBundle | null {
  return Object.hasOwn(TEMPLATE_BUNDLES, slug) ? TEMPLATE_BUNDLES[slug]! : null;
}

export { TEMPLATE_BUNDLES };
