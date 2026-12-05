// What "New collection" can start from: for each starter, the collections to make with their
// properties, views, templates and a few pages. Data only, naming properties and pages by name; the
// operations are in `start-collection.ts`. Keep them small: 3 to 8 properties, 2 or 3 views, at
// most 3 pages and 2 templates per collection.
import type { TransactionOps } from "@lydie/plugin-api";
import type { PropertyValue, ViewType } from "@lydie/plugin-api/databases";

type ChangeSchema = Parameters<TransactionOps["database"]["changeSchema"]>[0];
type ChangeViews = Parameters<TransactionOps["database"]["changeViews"]>[0];
type AddProperty = Parameters<TransactionOps["database"]["addProperty"]>[0];
type Rollup = NonNullable<NonNullable<AddProperty["config"]>["rollup"]>;

export type StarterProperty = NonNullable<ChangeSchema["add"]>[number];
export type StarterView = NonNullable<ChangeViews["add"]>[number];

export type StarterPage = {
  title: string;
  values?: Record<string, PropertyValue>;
  markdown?: string;
  // Relation property → titles of pages in the related collection.
  links?: Record<string, string[]>;
};

export type StarterCollection = {
  // What relations and rollups in the same starter call it.
  key: string;
  title: string;
  properties: StarterProperty[];
  // Two-way relations to a collection earlier in the list.
  relations?: { name: string; to: string; reverseName: string }[];
  // Over a relation on this collection, the other side of a later collection's included.
  rollups?: {
    name: string;
    relation: string;
    // A property of the related collection.
    of: string;
    function: Rollup["function"];
  }[];
  // The first one is the view the collection opens on.
  views: StarterView[];
  templates?: StarterPage[];
  pages?: StarterPage[];
};

export type Starter = {
  id: string;
  name: string;
  description: string;
  // Drawn beside its name.
  drawing: ViewType;
  // Made in this order.
  collections: StarterCollection[];
  // The collection that is opened (or shown, from the `/` menu).
  opens: string;
};

export const BLANK_STARTER = "blank";

// "2026-12-03" and 4 → "2026-12-07".
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const by = (propertyId: string) => ({ propertyId, direction: "asc" as const });

// `today` (YYYY-MM-DD): the dates of the example pages are near it.
export function starters(today: string): Starter[] {
  return [
    {
      id: BLANK_STARTER,
      name: "Blank",
      description: "An empty table",
      drawing: "table",
      opens: "collection",
      collections: [{ key: "collection", title: "Untitled collection", properties: [], views: [] }],
    },
    {
      id: "tasks",
      name: "Tasks",
      description: "Status, priority and due dates",
      drawing: "board",
      opens: "tasks",
      collections: [
        {
          key: "tasks",
          title: "Tasks",
          properties: [
            {
              name: "Status",
              type: "status",
              config: {
                options: [
                  { name: "To do", color: "gray", group: "todo" },
                  { name: "In progress", color: "blue", group: "inProgress" },
                  { name: "Done", color: "green", group: "complete" },
                ],
              },
            },
            {
              name: "Priority",
              type: "select",
              config: {
                options: [
                  { name: "High", color: "red" },
                  { name: "Medium", color: "orange" },
                  { name: "Low", color: "gray" },
                ],
              },
            },
            { name: "Due", type: "date" },
            { name: "Assignee", type: "person" },
          ],
          views: [
            { name: "Board", type: "board", config: { groupBy: by("Status") } },
            { name: "All tasks", type: "table", config: { sorts: [by("Due")] } },
            {
              name: "Calendar",
              type: "calendar",
              config: { layout: { calendarPropertyId: "Due" } },
            },
          ],
          templates: [
            {
              title: "Bug report",
              values: { Status: "To do", Priority: "High" },
              markdown:
                "## What happens\n\n## Steps to reproduce\n\n1. \n\n## What should happen instead\n",
            },
            {
              title: "Feature",
              values: { Status: "To do", Priority: "Medium" },
              markdown: "## Problem\n\n## Proposal\n\n## Done when\n\n- [ ] \n",
            },
          ],
        },
      ],
    },
    {
      id: "projects",
      name: "Projects & tasks",
      description: "Projects and their open tasks",
      drawing: "list",
      opens: "projects",
      collections: [
        {
          key: "projects",
          title: "Projects",
          properties: [
            {
              name: "Status",
              type: "status",
              config: {
                options: [
                  { name: "Planned", color: "gray", group: "todo" },
                  { name: "Active", color: "blue", group: "inProgress" },
                  { name: "Finished", color: "green", group: "complete" },
                ],
              },
            },
            { name: "Target date", type: "date" },
          ],
          rollups: [{ name: "Open tasks", relation: "Tasks", of: "Done", function: "unchecked" }],
          views: [
            { name: "All projects", type: "table", config: { sorts: [by("Target date")] } },
            { name: "Board", type: "board", config: { groupBy: by("Status") } },
          ],
          pages: [
            {
              title: "Example project",
              values: { Status: "Active", "Target date": addDays(today, 21) },
            },
          ],
        },
        {
          key: "tasks",
          title: "Project tasks",
          properties: [
            { name: "Done", type: "checkbox" },
            { name: "Due", type: "date" },
            { name: "Assignee", type: "person" },
          ],
          relations: [{ name: "Project", to: "projects", reverseName: "Tasks" }],
          views: [
            { name: "All tasks", type: "table", config: { sorts: [by("Due")] } },
            {
              name: "Calendar",
              type: "calendar",
              config: { layout: { calendarPropertyId: "Due" } },
            },
          ],
          pages: [
            {
              title: "Write the plan",
              values: { Done: true, Due: today },
              links: { Project: ["Example project"] },
            },
            {
              title: "Share it with the team",
              values: { Done: false, Due: addDays(today, 3) },
              links: { Project: ["Example project"] },
            },
          ],
        },
      ],
    },
    {
      id: "crm",
      name: "CRM",
      description: "Companies and a deal pipeline",
      drawing: "board",
      opens: "deals",
      collections: [
        {
          key: "companies",
          title: "Companies",
          properties: [
            { name: "Website", type: "url" },
            { name: "Contact", type: "text" },
            { name: "Email", type: "email" },
          ],
          rollups: [
            {
              name: "Total value",
              relation: "Deals",
              of: "Value",
              function: "sum",
            },
          ],
          views: [
            { name: "All companies", type: "table" },
            { name: "List", type: "list" },
          ],
          pages: [{ title: "Example company", values: { Contact: "Alex Example" } }],
        },
        {
          key: "deals",
          title: "Deals",
          properties: [
            {
              name: "Stage",
              type: "status",
              config: {
                options: [
                  { name: "Lead", color: "gray", group: "todo" },
                  { name: "Talking", color: "blue", group: "inProgress" },
                  { name: "Proposal", color: "purple", group: "inProgress" },
                  { name: "Won", color: "green", group: "complete" },
                  { name: "Lost", color: "red", group: "complete" },
                ],
              },
            },
            { name: "Value", type: "number", config: { numberFormat: "commas" } },
            { name: "Expected close", type: "date" },
          ],
          relations: [{ name: "Company", to: "companies", reverseName: "Deals" }],
          views: [
            { name: "Pipeline", type: "board", config: { groupBy: by("Stage") } },
            { name: "All deals", type: "table", config: { summaries: { Value: "Sum" } } },
          ],
          templates: [
            {
              title: "New lead",
              values: { Stage: "Lead" },
              markdown: "## What they need\n\n## Next step\n\n- [ ] \n",
            },
          ],
          pages: [
            {
              title: "Example deal",
              values: { Stage: "Talking", Value: 5000, "Expected close": addDays(today, 30) },
              links: { Company: ["Example company"] },
            },
          ],
        },
      ],
    },
    {
      id: "reading-list",
      name: "Reading list",
      description: "Books, ratings and covers",
      drawing: "chart",
      opens: "books",
      collections: [
        {
          key: "books",
          title: "Reading list",
          properties: [
            {
              name: "Status",
              type: "status",
              config: {
                options: [
                  { name: "To read", color: "gray", group: "todo" },
                  { name: "Reading", color: "blue", group: "inProgress" },
                  { name: "Finished", color: "green", group: "complete" },
                ],
              },
            },
            { name: "Author", type: "text" },
            {
              name: "Rating",
              type: "select",
              config: {
                options: ["★★★★★", "★★★★", "★★★", "★★", "★"].map((name) => ({
                  name,
                  color: "yellow" as const,
                })),
              },
            },
            { name: "Cover", type: "files" },
          ],
          views: [
            {
              name: "Shelf",
              type: "board",
              config: {
                groupBy: by("Status"),
                layout: { cover: { type: "property", propertyId: "Cover" }, coverStyle: "book" },
              },
            },
            { name: "All books", type: "table" },
            {
              name: "By status",
              type: "chart",
              config: { groupBy: by("Status"), layout: { chart: { kind: "donut" } } },
            },
          ],
          pages: [
            { title: "Middlemarch", values: { Status: "To read", Author: "George Eliot" } },
            {
              title: "The Left Hand of Darkness",
              values: { Status: "Reading", Author: "Ursula K. Le Guin" },
            },
            {
              title: "Invisible Cities",
              values: { Status: "Finished", Author: "Italo Calvino", Rating: "★★★★★" },
            },
          ],
        },
      ],
    },
    {
      id: "content-calendar",
      name: "Content calendar",
      description: "Posts on the days they go out",
      drawing: "calendar",
      opens: "content",
      collections: [
        {
          key: "content",
          title: "Content calendar",
          properties: [
            {
              name: "Status",
              type: "status",
              config: {
                options: [
                  { name: "Idea", color: "gray", group: "todo" },
                  { name: "Draft", color: "yellow", group: "inProgress" },
                  { name: "Scheduled", color: "blue", group: "inProgress" },
                  { name: "Published", color: "green", group: "complete" },
                ],
              },
            },
            { name: "Publish date", type: "date" },
            {
              name: "Channel",
              type: "select",
              config: {
                options: [
                  { name: "Blog", color: "purple" },
                  { name: "Newsletter", color: "orange" },
                  { name: "Social", color: "pink" },
                ],
              },
            },
          ],
          views: [
            {
              name: "Calendar",
              type: "calendar",
              config: { layout: { calendarPropertyId: "Publish date" } },
            },
            { name: "Board", type: "board", config: { groupBy: by("Status") } },
            { name: "All content", type: "table", config: { sorts: [by("Publish date")] } },
          ],
          templates: [
            {
              title: "Blog post",
              values: { Status: "Draft", Channel: "Blog" },
              markdown: "## Who it is for\n\n## Outline\n\n- \n\n## Draft\n",
            },
          ],
          pages: [
            {
              title: "Example post",
              values: { Status: "Draft", "Publish date": addDays(today, 2), Channel: "Blog" },
            },
          ],
        },
      ],
    },
  ];
}
