import { actorRef, LOCAL_USER_ID } from "@lydie/plugin-api";
import type { Activity, Actor, People, Person } from "@lydie/plugin-api";

type ActivityType = Activity["type"];

// Who worked on a page, from its activity: one entry per person, per agent and the person it
// worked for, and per system actor, newest first. The seeds are the activity log's, so everyone
// looks the same here, there and in comments.

// An agent that changed the page this recently is shown as still writing.
export const WRITING_MS = 2 * 60_000;

export type Contributor = {
  key: string;
  actor: Actor;
  // What they did, each kind once, in the order of `WORK`.
  types: ActivityType[];
  // The same by `WORK` line, with when they last did it: "Edited", 5 minutes ago.
  work: { label: string; lastAt: string }[];
  // How many agent sessions their changes came from (0 when the rows carry none).
  sessions: number;
  // Every actor ref their rows carry (an agent has one per session): what filters by them.
  refs: string[];
  lastAt: string;
};

const keyOf = (actor: Actor) =>
  actor.type === "agent"
    ? `agent:${actor.app.toLowerCase()}:${actor.onBehalfOf}`
    : `${actor.type}:${actor.id}`;

const later = (a: string, b: string) => (a > b ? a : b);

export function contributorsOf(items: readonly Activity[]): Contributor[] {
  type Entry = {
    actor: Actor;
    types: Map<ActivityType, string>;
    sessions: Set<string>;
    refs: Set<string>;
    lastAt: string;
  };
  const byKey = new Map<string, Entry>();
  for (const item of items) {
    const key = keyOf(item.actor);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        actor: item.actor,
        types: new Map(),
        sessions: new Set(),
        refs: new Set(),
        lastAt: item.lastAt,
      };
      byKey.set(key, entry);
    }
    const seen = entry.types.get(item.type);
    entry.types.set(item.type, seen ? later(seen, item.lastAt) : item.lastAt);
    if (item.sessionId) entry.sessions.add(item.sessionId);
    entry.refs.add(actorRef(item.actor));
    entry.lastAt = later(entry.lastAt, item.lastAt);
  }
  return [...byKey]
    .map(([key, { actor, types, sessions, refs, lastAt }]) => ({
      key,
      actor,
      types: WORK.flatMap(([kinds]) => kinds.filter((t) => types.has(t))),
      work: workLines(types, lastAt),
      sessions: sessions.size,
      refs: [...refs],
      lastAt,
    }))
    .sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
}

function workLines(types: ReadonlyMap<ActivityType, string>, lastAt: string) {
  const lines = WORK.flatMap(([kinds, label]) => {
    const times = kinds.flatMap((t) => types.get(t) ?? []);
    if (times.length === 0) return [];
    return [{ label: capitalize(label), lastAt: times.reduce(later) }];
  });
  return lines.length > 0 ? lines : [{ label: "Changed the page", lastAt }];
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Worth a button only when someone besides you had a hand in it: an agent, or another person.
// The system alone (sync, restores) is not.
export function othersWorkedOn(contributors: readonly Contributor[], me: string | null): boolean {
  return contributors.some(
    (c) => c.actor.type === "agent" || (c.actor.type === "user" && c.actor.id !== me),
  );
}

// The newest contributor while it is an agent that changed the page in the last two minutes:
// until when it counts as writing (ms since the epoch), else null.
export function writingUntil(contributors: readonly Contributor[]): number | null {
  const newest = contributors[0];
  if (newest?.actor.type !== "agent") return null;
  const at = Date.parse(newest.lastAt);
  return Number.isNaN(at) ? null : at + WRITING_MS;
}

const WORK: [ActivityType[], string][] = [
  [["doc.created"], "created the page"],
  [["doc.bodyUpdated"], "edited"],
  [["doc.renamed"], "renamed"],
  [["doc.propertiesChanged"], "changed properties"],
  [["database.changed"], "changed the collection"],
  [["doc.moved"], "moved"],
  [
    [
      "thread.created",
      "thread.replied",
      "thread.updated",
      "thread.resolved",
      "thread.deleted",
      "thread.restored",
    ],
    "commented",
  ],
  [["doc.deleted"], "moved to the trash"],
  [["doc.restored"], "restored"],
];

// "Created the page, edited, commented": what they did, at most three things.
export function workOf(types: readonly ActivityType[]): string {
  const said = WORK.filter(([kinds]) => kinds.some((t) => types.includes(t))).map(([, s]) => s);
  return capitalize(said.slice(0, 3).join(", ") || "changed the page");
}

// What someone is, for the panel's detail: a badge (a person, an app, or Lydie on its own) and a
// line or two about them.
export type About = { kind: "Person" | "App" | "Automatic"; lines: string[] };

const ROLES: Record<NonNullable<Person["role"]>, string> = {
  owner: "Owner of this workspace",
  admin: "Admin of this workspace",
  member: "Member of this workspace",
  guest: "Guest in this workspace",
};

export function aboutOf(contributor: Contributor, people: People, me: string | null): About {
  const { actor } = contributor;
  switch (actor.type) {
    case "user": {
      if (actor.id === LOCAL_USER_ID) return { kind: "Person", lines: ["You, on this computer"] };
      const person = people.get(actor.id);
      if (!person) {
        // An empty map is a list still loading, or a window without one.
        const gone = people.size > 0 && actor.id !== me;
        return { kind: "Person", lines: gone ? ["No longer in this workspace"] : [] };
      }
      const lines = [person.role ? ROLES[person.role] : null, person.email];
      return { kind: "Person", lines: lines.filter((l): l is string => !!l) };
    }
    case "agent": {
      const mine = actor.onBehalfOf === me || actor.onBehalfOf === LOCAL_USER_ID;
      const person = people.get(actor.onBehalfOf);
      const theirs = person?.name || person?.email || "a former member";
      const sessions = contributor.sessions > 1 ? ` · ${contributor.sessions} sessions` : "";
      if (actor.app.toLowerCase() === "api-token") {
        const line = mine ? "Your personal API token" : `${theirs}'s personal API token`;
        return { kind: "App", lines: [line + sessions] };
      }
      return { kind: "App", lines: [`Works for ${mine ? "you" : theirs}${sessions}`] };
    }
    case "system":
      return {
        kind: "Automatic",
        lines: [
          actor.id === "file-bridge"
            ? "Changes made to the folder's files outside Lydie"
            : "Lydie on its own: sync, restores and upkeep",
        ],
      };
  }
}

// The button's label: "Worked on by Claude, Maya and 2 others".
export function workedOnLabel(names: readonly string[]): string {
  const [first, second, third] = names;
  if (!first) return "Who worked on this";
  if (names.length === 1) return `Worked on by ${first}`;
  if (names.length === 2) return `Worked on by ${first} and ${second}`;
  if (names.length === 3) return `Worked on by ${first}, ${second} and ${third}`;
  const rest = names.length - 2;
  return `Worked on by ${first}, ${second} and ${rest} others`;
}
