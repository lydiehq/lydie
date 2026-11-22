// Four dashboard pages built from collections, chart views and widgets, for screenshots and
// demos: a habit tracker ("Life OS"), a reading year, a freelance studio's money, and a student's
// semester. Written through operations only, like demo.ts; dates are relative to `today` and the
// numbers come from a seeded generator, so every run draws the same dashboards.
import type {
  Operations,
  PropertyConfigInput,
  PropertyType,
  ViewConfigInput,
} from "@lydie/contract";
import type { OpsProxy } from "@lydie/runtime";

export type DashboardOps = Pick<OpsProxy<Operations>, "doc" | "database">;

export type DashboardOptions = {
  workspaceId: string;
  // YYYY-MM-DD. Default: the local date.
  today?: string;
};

export type DashboardResult = { dashboards: Record<string, string> };

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// mulberry32: small, fast and the same everywhere.
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Covers from Unsplash (free to use); a page shows them as its cover image.
const COVERS = {
  life: "https://images.unsplash.com/photo-1470770841072-f978cf4d019e?w=2000&q=80",
  reading: "https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=2000&q=80",
  studio: "https://images.unsplash.com/photo-1497436072909-60f360e1d4b1?w=2000&q=80",
  semester: "https://images.unsplash.com/photo-1519681393784-d120267933ba?w=2000&q=80",
};

export async function seedDashboards(
  ops: DashboardOps,
  options: DashboardOptions,
): Promise<DashboardResult> {
  const { workspaceId } = options;
  const today = options.today ?? localToday();
  const base = new Date(`${today}T12:00:00Z`);
  const day = (offset: number) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const short = (date: string) =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const year = Number(today.slice(0, 4));

  const page = (
    title: string,
    markdown: string,
    extra: { parentId?: string; properties?: Record<string, unknown> } = {},
  ) =>
    ops.doc
      .create({
        workspaceId,
        title,
        parentId: extra.parentId ?? null,
        markdown: `${markdown.trim()}\n`,
        ...(extra.properties ? { properties: extra.properties as never } : {}),
      })
      .then((d) => d.id);

  const collection = async (title: string, parentId: string) => {
    const def = await ops.database.create({ workspaceId, title, parentId });
    return { id: def.database.id, table: def.views[0]!.id };
  };
  const property = async (
    databaseId: string,
    name: string,
    key: string,
    type: PropertyType,
    config: PropertyConfigInput = {},
  ) => (await ops.database.addProperty({ databaseId, name, key, type, config })).id;
  const view = (
    databaseId: string,
    name: string,
    type: "table" | "board" | "list" | "calendar" | "chart",
    config: ViewConfigInput,
  ) => ops.database.createView({ databaseId, name, type, config: config as never });
  const rows = async (
    databaseId: string,
    list: { title: string; values: Record<string, unknown>; markdown?: string }[],
  ) => {
    for (let i = 0; i < list.length; i += 500)
      await ops.database.writeRows({ databaseId, rows: list.slice(i, i + 500) as never });
  };
  const is = (propertyId: string, value: string | string[]) =>
    Array.isArray(value)
      ? { type: "condition" as const, propertyId, op: "in" as const, value }
      : { type: "condition" as const, propertyId, op: "eq" as const, value };

  const dashboards: Record<string, string> = {};

  // ---- 1. Life OS: habits as heatmaps, sleep and mood

  {
    const rand = random(7);
    const home = await page("Life OS", "Loading…", {
      properties: { icon: "🌱", cover: COVERS.life, "full-width": true },
    });
    const log = await collection("Habit log", home);
    const date = await property(log.id, "Date", "date", "date");
    const workout = await property(log.id, "Workout", "workout", "checkbox");
    const read = await property(log.id, "Read", "read", "checkbox");
    const meditate = await property(log.id, "Meditate", "meditate", "checkbox");
    const sleep = await property(log.id, "Sleep", "sleep", "number", { decimals: 1 });
    const mood = await property(log.id, "Mood", "mood", "select", {
      options: [
        { name: "Great", color: "green" },
        { name: "Good", color: "blue" },
        { name: "Okay", color: "yellow" },
        { name: "Rough", color: "red" },
      ],
    });
    await property(log.id, "Steps", "steps", "number", { numberFormat: "commas" });

    const entries = [];
    for (let i = 300; i >= 0; i--) {
      const d = day(-i);
      const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
      // The habit got easier over the year, with a 19-day run going now; summer was patchy.
      const progress = 1 - i / 300;
      const summer = i > 120 && i < 170;
      const worked =
        i < 19 ||
        (!summer && rand() < 0.35 + progress * 0.4 - (weekday === 0 ? 0.25 : 0)) ||
        (summer && rand() < 0.2);
      const didRead = i !== 19 && rand() < (weekday === 6 || weekday === 0 ? 0.92 : 0.7);
      const sat = i < 60 ? rand() < 0.75 : rand() < 0.35;
      const hours =
        Math.round((6.4 + rand() * 1.8 + (worked ? 0.3 : 0) + progress * 0.4) * 10) / 10;
      const roll = rand() + (worked ? 0.18 : 0) + (hours > 7.5 ? 0.1 : 0);
      entries.push({
        title: short(d),
        values: {
          date: d,
          workout: worked,
          read: didRead,
          meditate: sat,
          sleep: hours,
          mood: roll > 0.95 ? "Great" : roll > 0.55 ? "Good" : roll > 0.2 ? "Okay" : "Rough",
          steps: Math.round(4000 + rand() * 7000 + (worked ? 3500 : 0)),
        },
      });
    }
    await rows(log.id, entries);
    await ops.database.renameView({ id: log.table, name: "Log" });
    await ops.database.updateView({
      id: log.table,
      config: { sorts: [{ propertyId: date, direction: "desc" }], limit: 7 },
    });
    const heat = (name: string, measured: string, color: "green" | "purple" | "blue") =>
      view(log.id, name, "chart", {
        layout: {
          chart: {
            kind: "heatmap",
            measure: "checked",
            measurePropertyId: measured,
            datePropertyId: date,
            color,
          },
        },
      });
    await heat("Workouts", workout, "green");
    await heat("Reading", read, "purple");
    await heat("Meditation", meditate, "blue");
    await view(log.id, "Sleep", "chart", {
      filter: { type: "condition", propertyId: date, op: "gte", value: day(-7 * 20) },
      groupBy: { propertyId: date, direction: "asc", dateBucket: "week" },
      layout: {
        chart: { kind: "line", measure: "average", measurePropertyId: sleep, color: "purple" },
      },
    });
    await view(log.id, "Mood", "chart", {
      filter: { type: "condition", propertyId: date, op: "gte", value: day(-90) },
      groupBy: { propertyId: mood, direction: "asc" },
      layout: { chart: { kind: "donut" } },
    });
    await view(log.id, "Workouts this year", "chart", {
      filter: { type: "condition", propertyId: date, op: "gte", value: `${year}-01-01` },
      layout: {
        chart: { kind: "number", measure: "checked", measurePropertyId: workout, goal: 200 },
      },
    });

    await ops.doc.update({
      id: home,
      markdown: `
*Small things, every day.* Every day is a note in **Habit log**, a plain Markdown file with a few checkboxes in its frontmatter. Everything below is a view of those files.

::::columns
:::column
![[clock.widget]]
:::

:::column
![[progress.widget#year]]
:::

:::column
![[countdown.widget#${year + 1}-01-01 New Year]]
:::
::::

## Habits

::::columns
:::column
![[Habit log.base#Workouts]]
:::

:::column
![[Habit log.base#Reading]]
:::
::::

::::columns
:::column{width="34%"}
![[Habit log.base#Workouts this year]]
:::

:::column
![[Habit log.base#Meditation]]
:::
::::

## Body and mind

::::columns
:::column{width="58%"}
![[Habit log.base#Sleep]]
:::

:::column
![[Habit log.base#Mood]]
:::
::::

## The big picture

![[life.widget#1994-06-14]]

## Last seven days

![[Habit log.base#Log]]
`,
    });
    dashboards["Life OS"] = home;
  }

  // ---- 2. Reading: a year of books

  {
    const rand = random(11);
    const home = await page("Reading 2026", "Loading…", {
      properties: { icon: "📚", cover: COVERS.reading, "full-width": true },
    });
    const books = await collection("Books", home);
    await property(books.id, "Author", "author", "text");
    const status = await property(books.id, "Status", "status", "status", {
      options: [
        { name: "Want to read", color: "gray", group: "todo" },
        { name: "Reading", color: "blue", group: "inProgress" },
        { name: "Finished", color: "green", group: "complete" },
        { name: "Abandoned", color: "red", group: "complete" },
      ],
    });
    const genre = await property(books.id, "Genre", "genre", "select", {
      options: [
        { name: "Literary fiction", color: "purple" },
        { name: "Sci-fi", color: "blue" },
        { name: "Fantasy", color: "pink" },
        { name: "Non-fiction", color: "orange" },
        { name: "History", color: "brown" },
        { name: "Mystery", color: "red" },
        { name: "Poetry", color: "yellow" },
      ],
    });
    const pages = await property(books.id, "Pages", "pages", "number");
    const rating = await property(books.id, "Rating", "rating", "select", {
      options: [
        { name: "★★★★★", color: "green" },
        { name: "★★★★", color: "blue" },
        { name: "★★★", color: "yellow" },
        { name: "★★", color: "orange" },
        { name: "★", color: "red" },
      ],
    });
    const finished = await property(books.id, "Finished", "finished", "date");
    await property(books.id, "Format", "format", "select", {
      options: [
        { name: "Paper", color: "brown" },
        { name: "E-book", color: "gray" },
        { name: "Audio", color: "purple" },
      ],
    });
    const list: [string, string, string, number][] = [
      ["Tomorrow, and Tomorrow, and Tomorrow", "Gabrielle Zevin", "Literary fiction", 401],
      ["Project Hail Mary", "Andy Weir", "Sci-fi", 476],
      ["The Left Hand of Darkness", "Ursula K. Le Guin", "Sci-fi", 304],
      ["Piranesi", "Susanna Clarke", "Fantasy", 272],
      ["Thinking in Systems", "Donella Meadows", "Non-fiction", 240],
      ["The Dawn of Everything", "David Graeber & David Wengrow", "History", 704],
      ["Klara and the Sun", "Kazuo Ishiguro", "Literary fiction", 307],
      ["The Remains of the Day", "Kazuo Ishiguro", "Literary fiction", 258],
      ["A Psalm for the Wild-Built", "Becky Chambers", "Sci-fi", 160],
      ["The Thursday Murder Club", "Richard Osman", "Mystery", 382],
      ["Four Thousand Weeks", "Oliver Burkeman", "Non-fiction", 288],
      ["Babel", "R. F. Kuang", "Fantasy", 545],
      ["The Overstory", "Richard Powers", "Literary fiction", 502],
      ["Exhalation", "Ted Chiang", "Sci-fi", 350],
      ["SPQR", "Mary Beard", "History", 608],
      ["The Name of the Rose", "Umberto Eco", "Mystery", 536],
      ["Station Eleven", "Emily St. John Mandel", "Literary fiction", 333],
      ["The Body Keeps the Score", "Bessel van der Kolk", "Non-fiction", 464],
      ["Leviathan Wakes", "James S. A. Corey", "Sci-fi", 561],
      ["The Hobbit", "J. R. R. Tolkien", "Fantasy", 310],
      ["Devotions", "Mary Oliver", "Poetry", 480],
      ["Sapiens", "Yuval Noah Harari", "History", 443],
      ["The Secret History", "Donna Tartt", "Mystery", 559],
      ["Sea of Tranquility", "Emily St. John Mandel", "Literary fiction", 255],
      ["Children of Time", "Adrian Tchaikovsky", "Sci-fi", 600],
      ["The Midnight Library", "Matt Haig", "Literary fiction", 288],
      ["Atomic Habits", "James Clear", "Non-fiction", 320],
      ["The Name of the Wind", "Patrick Rothfuss", "Fantasy", 662],
      ["The Guns of August", "Barbara W. Tuchman", "History", 511],
      ["Anxious People", "Fredrik Backman", "Literary fiction", 341],
      ["The Three-Body Problem", "Cixin Liu", "Sci-fi", 400],
      ["Circe", "Madeline Miller", "Fantasy", 393],
      ["Pachinko", "Min Jin Lee", "Literary fiction", 490],
      ["Gödel, Escher, Bach", "Douglas Hofstadter", "Non-fiction", 777],
      ["Ariel", "Sylvia Plath", "Poetry", 112],
      ["The Big Sleep", "Raymond Chandler", "Mystery", 231],
      ["Dune", "Frank Herbert", "Sci-fi", 688],
      ["Educated", "Tara Westover", "Non-fiction", 352],
      ["Wolf Hall", "Hilary Mantel", "Literary fiction", 653],
      ["Shōgun", "James Clavell", "History", 1152],
      ["The Fifth Season", "N. K. Jemisin", "Fantasy", 468],
      ["Never Let Me Go", "Kazuo Ishiguro", "Literary fiction", 288],
      ["Bewilderment", "Richard Powers", "Literary fiction", 278],
      ["The Ministry for the Future", "Kim Stanley Robinson", "Sci-fi", 563],
    ];
    const ratings = ["★★★★★", "★★★★", "★★★★", "★★★", "★★★★★", "★★"];
    const formats = ["Paper", "Paper", "E-book", "Audio"];
    // Dates of finished books spread over the year so far, a few more in the summer.
    const daysSoFar = Math.round((base.getTime() - Date.UTC(year, 0, 1, 12)) / 86_400_000);
    const finishedCount = 31;
    const entries = list.map(([title, by, g, n], i) => {
      const values: Record<string, unknown> = {
        author: by,
        genre: g,
        pages: n,
        format: formats[i % formats.length],
      };
      if (i < finishedCount) {
        const at = Math.round(((i + 0.5) / finishedCount) * daysSoFar + (rand() - 0.5) * 8);
        values.status = "Finished";
        values.finished = day(-Math.max(1, daysSoFar - at));
        values.rating = ratings[Math.floor(rand() * ratings.length)];
      } else if (i < finishedCount + 3) values.status = "Reading";
      else if (i === finishedCount + 3) {
        values.status = "Abandoned";
        values.rating = "★";
      } else values.status = "Want to read";
      return { title, values };
    });
    await rows(books.id, entries);
    await ops.database.renameView({ id: books.table, name: "Library" });
    await ops.database.updateView({
      id: books.table,
      config: { sorts: [{ propertyId: finished, direction: "desc" }] },
    });
    await view(books.id, "Shelf", "board", {
      groupBy: { propertyId: status, direction: "asc" },
    });
    await view(books.id, "Now reading", "list", { filter: is(status, "Reading") });
    await view(books.id, "Books this year", "chart", {
      filter: is(status, "Finished"),
      layout: { chart: { kind: "number", goal: 40 } },
    });
    await view(books.id, "Pages read", "chart", {
      filter: is(status, "Finished"),
      layout: { chart: { kind: "number", measure: "sum", measurePropertyId: pages } },
    });
    await view(books.id, "Pages per month", "chart", {
      filter: is(status, "Finished"),
      groupBy: { propertyId: finished, direction: "asc", dateBucket: "month" },
      layout: {
        chart: { kind: "bar", measure: "sum", measurePropertyId: pages, color: "purple" },
      },
    });
    await view(books.id, "Genres", "chart", {
      filter: is(status, "Finished"),
      groupBy: { propertyId: genre, direction: "asc" },
      layout: { chart: { kind: "donut" } },
    });
    await view(books.id, "Ratings", "chart", {
      filter: is(status, ["Finished", "Abandoned"]),
      groupBy: { propertyId: rating, direction: "asc", hideEmpty: true },
      layout: { chart: { kind: "bar" } },
    });
    await view(books.id, "Books over the year", "chart", {
      filter: is(status, "Finished"),
      groupBy: { propertyId: finished, direction: "asc", dateBucket: "month" },
      layout: { chart: { kind: "line", cumulative: true, color: "green" } },
    });

    // Minutes read per day, for the heatmap.
    const sessions = await collection("Reading sessions", home);
    const sessionDate = await property(sessions.id, "Date", "date", "date");
    const minutes = await property(sessions.id, "Minutes", "minutes", "number");
    const sessionRows = [];
    for (let i = 364; i >= 0; i--) {
      const weekday = new Date(`${day(-i)}T12:00:00Z`).getUTCDay();
      if (rand() < (weekday === 0 || weekday === 6 ? 0.12 : 0.3) && i > 2) continue;
      const long = weekday === 0 || weekday === 6;
      sessionRows.push({
        title: short(day(-i)),
        values: { date: day(-i), minutes: Math.round(10 + rand() * (long ? 110 : 45)) },
      });
    }
    await rows(sessions.id, sessionRows);
    await view(sessions.id, "Minutes read", "chart", {
      layout: {
        chart: {
          kind: "heatmap",
          measure: "sum",
          measurePropertyId: minutes,
          datePropertyId: sessionDate,
          color: "purple",
        },
      },
    });

    await ops.doc.update({
      id: home,
      markdown: `
Forty books this year, or bust. Every book is a page in **Books** (its frontmatter holds the author, pages and rating), so the notes I write while reading live right next to the numbers.

::::columns
:::column
![[Books.base#Books this year]]
:::

:::column
![[Books.base#Pages read]]
:::

:::column
![[countdown.widget#${year}-12-31 the end of the reading year]]
:::
::::

![[Reading sessions.base#Minutes read]]

::::columns
:::column{width="58%"}
![[Books.base#Pages per month]]
:::

:::column
![[Books.base#Genres]]
:::
::::

::::columns
:::column{width="58%"}
![[Books.base#Books over the year]]
:::

:::column
![[Books.base#Ratings]]
:::
::::

## On the nightstand

![[Books.base#Shelf]]
`,
    });
    dashboards["Reading 2026"] = home;
  }

  // ---- 3. Studio HQ: a freelance studio's money

  {
    const rand = random(23);
    const home = await page("Studio HQ", "Loading…", {
      properties: { icon: "💼", cover: COVERS.studio, "full-width": true },
    });
    const invoices = await collection("Invoices", home);
    const client = await property(invoices.id, "Client", "client", "select", {
      options: [
        { name: "Northwind", color: "blue" },
        { name: "Fjord Coffee", color: "brown" },
        { name: "Atlas Health", color: "green" },
        { name: "Kite Labs", color: "purple" },
        { name: "Moss & Stone", color: "orange" },
        { name: "Others", color: "gray" },
      ],
    });
    const amount = await property(invoices.id, "Amount", "amount", "number", {
      numberFormat: "currency",
      currency: "EUR",
      decimals: 0,
    });
    const invStatus = await property(invoices.id, "Status", "status", "status", {
      options: [
        { name: "Draft", color: "gray", group: "todo" },
        { name: "Sent", color: "blue", group: "inProgress" },
        { name: "Overdue", color: "red", group: "inProgress" },
        { name: "Paid", color: "green", group: "complete" },
      ],
    });
    const issued = await property(invoices.id, "Issued", "issued", "date");
    await property(invoices.id, "Due", "due", "date");
    const clients = ["Northwind", "Fjord Coffee", "Atlas Health", "Kite Labs", "Moss & Stone"];
    const weights = [0.3, 0.2, 0.2, 0.15, 0.1];
    const invoiceRows = [];
    let number = 101;
    const daysSoFar = Math.round((base.getTime() - Date.UTC(year, 0, 1, 12)) / 86_400_000);
    for (let at = 3; at < daysSoFar; at += 3 + Math.floor(rand() * 6)) {
      const pick = rand();
      let acc = 0;
      let who = "Others";
      for (let i = 0; i < clients.length; i++) {
        acc += weights[i]!;
        if (pick < acc) {
          who = clients[i]!;
          break;
        }
      }
      const growth = 0.7 + (at / daysSoFar) * 0.7;
      const value = Math.round(((800 + rand() * 4200) * growth) / 50) * 50;
      const issuedOn = day(at - daysSoFar);
      const age = daysSoFar - at;
      const state =
        age > 45
          ? rand() < 0.04
            ? "Overdue"
            : "Paid"
          : age > 30
            ? rand() < 0.5
              ? "Overdue"
              : "Paid"
            : age > 6
              ? rand() < 0.4
                ? "Sent"
                : "Paid"
              : rand() < 0.5
                ? "Draft"
                : "Sent";
      invoiceRows.push({
        title: `INV-${number++} ${who}`,
        values: {
          client: who,
          amount: value,
          status: state,
          issued: issuedOn,
          due: day(at - daysSoFar + 30),
        },
      });
    }
    await rows(invoices.id, invoiceRows);
    await ops.database.renameView({ id: invoices.table, name: "All invoices" });
    await ops.database.updateView({
      id: invoices.table,
      config: { sorts: [{ propertyId: issued, direction: "desc" }] },
    });
    await view(invoices.id, "Revenue", "chart", {
      filter: is(invStatus, "Paid"),
      layout: {
        chart: { kind: "number", measure: "sum", measurePropertyId: amount, goal: 150000 },
      },
    });
    await view(invoices.id, "Outstanding", "chart", {
      filter: is(invStatus, ["Sent", "Overdue"]),
      layout: { chart: { kind: "number", measure: "sum", measurePropertyId: amount } },
    });
    await view(invoices.id, "Overdue", "chart", {
      filter: is(invStatus, "Overdue"),
      layout: { chart: { kind: "number", measure: "sum", measurePropertyId: amount } },
    });
    await view(invoices.id, "Revenue by month", "chart", {
      filter: is(invStatus, "Paid"),
      groupBy: { propertyId: issued, direction: "asc", dateBucket: "month" },
      layout: { chart: { kind: "bar", measure: "sum", measurePropertyId: amount, color: "blue" } },
    });
    await view(invoices.id, "Year to date", "chart", {
      filter: is(invStatus, "Paid"),
      groupBy: { propertyId: issued, direction: "asc", dateBucket: "week" },
      layout: {
        chart: {
          kind: "line",
          measure: "sum",
          measurePropertyId: amount,
          cumulative: true,
          color: "green",
        },
      },
    });
    await view(invoices.id, "By client", "chart", {
      filter: is(invStatus, "Paid"),
      groupBy: { propertyId: client, direction: "asc", hideEmpty: true },
      layout: { chart: { kind: "bar", measure: "sum", measurePropertyId: amount } },
    });
    await view(invoices.id, "Pipeline", "chart", {
      groupBy: { propertyId: invStatus, direction: "asc" },
      layout: { chart: { kind: "donut", measure: "sum", measurePropertyId: amount } },
    });
    await view(invoices.id, "To chase", "table", {
      filter: is(invStatus, ["Sent", "Overdue"]),
      sorts: [{ propertyId: issued, direction: "asc" }],
    });

    const quarterEnds = [`${year}-04-30`, `${year}-07-31`, `${year}-10-31`, `${year + 1}-01-31`];
    const nextTax = quarterEnds.find((d) => d >= today) ?? quarterEnds.at(-1)!;
    await ops.doc.update({
      id: home,
      markdown: `
::::columns
:::column
![[Invoices.base#Revenue]]
:::

:::column
![[Invoices.base#Outstanding]]
:::

:::column
![[countdown.widget#${nextTax} VAT return due]]
:::
::::

::::columns
:::column{width="62%"}
![[Invoices.base#Year to date]]
:::

:::column
![[Invoices.base#Pipeline]]
:::
::::

::::columns
:::column{width="62%"}
![[Invoices.base#Revenue by month]]
:::

:::column
![[Invoices.base#By client]]
:::
::::

## To chase

![[Invoices.base#To chase]]
`,
    });
    dashboards["Studio HQ"] = home;
  }

  // ---- 4. Semester: study hours, assignments, grades

  {
    const rand = random(31);
    const home = await page("Autumn semester", "Loading…", {
      properties: { icon: "🎓", cover: COVERS.semester, "full-width": true },
    });
    const courses = [
      { name: "Linear Algebra", color: "blue" as const },
      { name: "Organic Chemistry", color: "green" as const },
      { name: "Cognitive Psychology", color: "pink" as const },
      { name: "Philosophy of Mind", color: "purple" as const },
      { name: "French B2", color: "orange" as const },
    ];
    const sessions = await collection("Study sessions", home);
    const sDate = await property(sessions.id, "Date", "date", "date");
    const sCourse = await property(sessions.id, "Course", "course", "select", {
      options: courses,
    });
    const hours = await property(sessions.id, "Hours", "hours", "number", { decimals: 1 });
    const studyRows = [];
    const term = 84;
    for (let i = term; i >= 0; i--) {
      const weekday = new Date(`${day(-i)}T12:00:00Z`).getUTCDay();
      const exams = i < 21;
      const n = rand() < (weekday === 6 ? 0.25 : 0.82 + (exams ? 0.15 : 0)) ? (exams ? 3 : 2) : 0;
      for (let k = 0; k < n; k++) {
        const c = courses[Math.floor(rand() * rand() * courses.length)]!;
        studyRows.push({
          title: `${c.name} · ${short(day(-i))}`,
          values: {
            date: day(-i),
            course: c.name,
            hours: Math.round((0.5 + rand() * (exams ? 2.5 : 1.6)) * 2) / 2,
          },
        });
      }
    }
    await rows(sessions.id, studyRows);
    await view(sessions.id, "Study streak", "chart", {
      layout: {
        chart: {
          kind: "heatmap",
          measure: "sum",
          measurePropertyId: hours,
          datePropertyId: sDate,
          weeks: 13,
          color: "pink",
        },
      },
    });
    await view(sessions.id, "Hours by course", "chart", {
      groupBy: { propertyId: sCourse, direction: "asc" },
      layout: { chart: { kind: "bar", measure: "sum", measurePropertyId: hours } },
    });
    await view(sessions.id, "Hours this term", "chart", {
      layout: { chart: { kind: "number", measure: "sum", measurePropertyId: hours, goal: 250 } },
    });
    await view(sessions.id, "Hours per week", "chart", {
      groupBy: { propertyId: sDate, direction: "asc", dateBucket: "week" },
      layout: {
        chart: { kind: "bar", measure: "sum", measurePropertyId: hours, color: "pink" },
      },
    });

    const assignments = await collection("Assignments", home);
    const aCourse = await property(assignments.id, "Course", "course", "select", {
      options: courses,
    });
    const aStatus = await property(assignments.id, "Status", "status", "status", {
      options: [
        { name: "Not started", color: "gray", group: "todo" },
        { name: "In progress", color: "yellow", group: "inProgress" },
        { name: "Handed in", color: "blue", group: "complete" },
        { name: "Graded", color: "green", group: "complete" },
      ],
    });
    const due = await property(assignments.id, "Due", "due", "date");
    const grade = await property(assignments.id, "Grade", "grade", "number", { decimals: 0 });
    const kinds = ["Problem set", "Lab report", "Essay", "Quiz", "Reading response"];
    const assignmentRows = [];
    for (let i = 0; i < 34; i++) {
      const c = courses[i % courses.length]!;
      const at = -term + Math.round((i / 34) * (term + 30));
      const state =
        at < -10
          ? "Graded"
          : at < 0
            ? rand() < 0.5
              ? "Graded"
              : "Handed in"
            : at < 7
              ? "In progress"
              : "Not started";
      assignmentRows.push({
        title: `${c.name}: ${kinds[(i * 3) % kinds.length]} ${Math.floor(i / courses.length) + 1}`,
        values: {
          course: c.name,
          status: state,
          due: day(at),
          ...(state === "Graded" ? { grade: Math.round(68 + rand() * 30) } : {}),
        },
      });
    }
    await rows(assignments.id, assignmentRows);
    await view(assignments.id, "Due", "calendar", {
      layout: { calendarPropertyId: due, showWeekends: true },
    });
    await view(assignments.id, "Progress", "chart", {
      groupBy: { propertyId: aStatus, direction: "asc" },
      layout: { chart: { kind: "donut" } },
    });
    await view(assignments.id, "Average grade", "chart", {
      groupBy: { propertyId: aCourse, direction: "asc" },
      layout: {
        chart: { kind: "bar", measure: "average", measurePropertyId: grade, color: "green" },
      },
    });
    await view(assignments.id, "Graded", "chart", {
      filter: is(aStatus, "Graded"),
      layout: { chart: { kind: "number", measure: "average", measurePropertyId: grade } },
    });

    await ops.doc.update({
      id: home,
      markdown: `
::::columns
:::column
![[countdown.widget#${day(26)} Finals week]]
:::

:::column
![[progress.widget#month]]
:::

:::column
![[Study sessions.base#Hours this term]]
:::
::::

::::columns
:::column{width="45%"}
![[Study sessions.base#Study streak]]
:::

:::column
![[Study sessions.base#Hours per week]]
:::
::::

::::columns
:::column
![[Study sessions.base#Hours by course]]
:::

:::column
![[Assignments.base#Average grade]]
:::

:::column{width="28%"}
![[Assignments.base#Progress]]
:::
::::

## Coming up

![[Assignments.base#Due]]
`,
    });
    dashboards["Autumn semester"] = home;
  }

  return { dashboards };
}
