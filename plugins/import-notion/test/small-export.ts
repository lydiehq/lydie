// A small Notion HTML export, written as the export lays it out: a page with a sub-page and an
// inline database, a full-page database whose rows relate to the inline one, files and links.
import type { ImportEntry } from "@lydie/plugin-api/import";

export const ID = {
  home: "11111111111111111111111111111111",
  plan: "22222222222222222222222222222222",
  tasks: "33333333333333333333333333333333",
  write: "44444444444444444444444444444444",
  ship: "55555555555555555555555555555555",
  projects: "66666666666666666666666666666666",
  lydie: "77777777777777777777777777777777",
};

export const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export function page(title: string, body: string, extra = "") {
  return `<html><head><meta charset="utf-8"/><title>${title}</title></head><body><article id="x" class="page sans"><header><div class="page-header-icon undefined"><span class="icon">🏠</span></div><h1 class="page-title">${title}</h1><p class="page-description"></p>${extra}</header>${body}</article></body></html>`;
}

export const prop = (type: string, name: string, cell: string) =>
  `<tr class="property-row property-row-${type}"><th><span class="icon property-icon"></span>${name}</th><td>${cell}</td></tr>`;

export const HOME = `Home ${ID.home}`;
const TASKS_DIR = `${HOME}/Tasks ${ID.tasks}`;
const PROJECTS = `Projects ${ID.projects}`;

export const files: Record<string, string> = {
  [`${HOME}.html`]: page(
    "Home",
    `<div class="page-body"><p>See <a href="${enc(`${HOME}/Plan ${ID.plan}.html`)}">the plan</a>.</p><figure class="image"><a href="${enc(`${HOME}/cat.jpg`)}"><img src="${enc(`${HOME}/cat.jpg`)}"/></a></figure><div class="collection-content"><h4 class="collection-title">Tasks</h4><table class="collection-content"><thead><tr><th><span class="icon property-icon"><svg class="typesTitle"></svg></span>Task</th><th><span class="icon property-icon"><svg class="typesStatus"></svg></span>Status</th><th><span class="icon property-icon"><svg class="typesNumber"></svg></span>Points</th></tr></thead><tbody><tr><td class="cell-title"><a href="${enc(`${TASKS_DIR}/Ship ${ID.ship}.html`)}">Ship</a></td></tr><tr><td class="cell-title"><a href="${enc(`${TASKS_DIR}/Write ${ID.write}.html`)}">Write</a></td></tr></tbody></table></div><figure class="link-to-page"><a href="${enc(`${HOME}/Plan ${ID.plan}.html`)}">Plan</a></figure></div>`,
  ),
  [`${HOME}/Plan ${ID.plan}.html`]: page("Plan", '<div class="page-body"><p>The plan.</p></div>'),
  [`${HOME}/cat.jpg`]: "jpg",
  [`${TASKS_DIR}/Write ${ID.write}.html`]: page(
    "Write",
    '<div class="page-body"><p>Draft first.</p></div>',
    `<table class="properties"><tbody>${prop("status", "Status", '<span class="status-value select-value-color-green">Done</span>')}${prop("relation", "Project", `<a href="${enc(`../../${PROJECTS}/Lydie ${ID.lydie}.html`)}">Lydie</a>`)}${prop("date", "Due", "<time>@November 12, 2026 3:00 PM</time>")}${prop("formula", "Score", "42")}${prop("file", "Spec", `<a href="${enc("spec.pdf")}">spec.pdf</a>`)}</tbody></table>`,
  ),
  [`${TASKS_DIR}/spec.pdf`]: "pdf",
  [`${TASKS_DIR}/Ship ${ID.ship}.html`]: page(
    "Ship",
    '<div class="page-body"></div>',
    `<table class="properties"><tbody>${prop("status", "Status", '<span class="status-value select-value-color-gray">Not started</span>')}${prop("formula", "Score", "7")}</tbody></table>`,
  ),
  [`${PROJECTS}.html`]: page(
    "Projects",
    `<table class="collection-content"><thead><tr><th><span class="icon property-icon"><svg class="typesTitle"></svg></span>Name</th><th><span class="icon property-icon"><svg class="typesMultipleSelect"></svg></span>Tags</th></tr></thead><tbody><tr><td class="cell-title"><a href="${enc(`${PROJECTS}/Lydie ${ID.lydie}.html`)}">Lydie</a></td></tr></tbody></table>`,
  ),
  [`${PROJECTS}/Lydie ${ID.lydie}.html`]: page(
    "Lydie",
    '<div class="page-body"><p>A project.</p></div>',
    `<table class="properties"><tbody>${prop("multi_select", "Tags", '<span class="selected-value select-value-color-blue">app</span><span class="selected-value select-value-color-red">writing</span>')}</tbody></table>`,
  ),
  [`${PROJECTS}.csv`]: "Name,Tags",
  "index.html": "<html></html>",
};

export function entries(source: Record<string, string>): ImportEntry[] {
  return Object.entries(source).map(([path, content]) => ({
    path,
    size: content.length,
    read: async () => new TextEncoder().encode(content),
    text: async () => content,
  }));
}
