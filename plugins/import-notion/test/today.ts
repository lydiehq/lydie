// Parts of a Notion HTML export as it is written since 2025, unlike the older one in read.test.ts:
// folders have no ids, property icons are image files, emoji are attributes, an inline database's
// block has its id, and every database has a CSV beside its folder.
export const id = (digit: string) => digit.repeat(32);

const dashed = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

export const href = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const icon = (name: string) =>
  `<span class="icon property-icon"><img src="https://app.notion.com/icons/${name}_gray.svg" style="width:14px"/></span>`;

export const page = (title: string, body: string, properties?: string, emoji?: string) =>
  `<html><head><title>${title}</title></head><body><article id="x" class="page sans"><header>${emoji ? `<div class="page-header-icon undefined"><span class="icon" data-emoji="${emoji}"></span></div>` : ""}<h1 class="page-title" dir="auto">${title}</h1><p class="page-description" dir="auto"></p>${properties === undefined ? "" : `<table class="properties"><tbody>${properties}</tbody></table>`}</header><div class="page-body">${body}</div></article><span class="sans" style="font-size:14px;padding-top:2em"></span></body></html>`;

export const property = (type: string, iconName: string, name: string, value: string) =>
  `<tr class="property-row property-row-${type}"><th>${icon(iconName)}${name}</th><td>${value}</td></tr>`;

export const status = (name: string, color = "") =>
  `<span class="status-value${color ? ` select-value-color-${color}` : ""}"><div class="status-dot"></div>${name}</span>`;

// The columns are [icon, name], the title's icon "font"; a row's link is its path in the export, or
// its address on Notion when the export left the page out.
export type ViewRow = { id: string; title: string; link: string | null; cells: string[] };

export const remote = (title: string, hex: string) =>
  `https://app.notion.com/p/${title.replace(/\W+/g, "-")}-${hex}?pvs=21`;

function table(columns: [string, string][], rows: ViewRow[]): string {
  const body = rows.map((row) => {
    const link = row.link === null ? remote(row.title, row.id) : href(row.link);
    let next = 0;
    const cells = columns.map(([name]) =>
      name === "font"
        ? `<td class="cell-title"><a href="${link}" data-notion-page-id="${dashed(row.id)}">${row.title}</a></td>`
        : `<td class="cell-a}b">${row.cells[next++] ?? ""}</td>`,
    );
    return `<tr id="${dashed(row.id)}">${cells.join("")}</tr>`;
  });
  return `<div class="collection-content-wrapper"><table class="collection-content"><colgroup><col/></colgroup><thead><tr>${columns.map(([i, name]) => `<th>${icon(i)}${name}</th>`).join("")}</tr></thead><tbody>${body.join("")}</tbody></table></div><br/><br/>`;
}

export const inline = (
  block: string,
  title: string,
  columns: [string, string][],
  rows: ViewRow[],
) =>
  `<div id="${dashed(block)}" class="collection-content" dir="ltr"><h4 class="collection-title">${title}</h4>${table(columns, rows)}</div>`;

// A database's own page has its table alone, with no box or title.
export const fullPage = table;
