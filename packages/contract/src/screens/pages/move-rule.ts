// What stands in the way of a move that other people would notice: a refusal, or a question. The phone's
// screens and the web's sidebar ask here, so both say the same.
import type { AccessLevelValue, DocumentAccess, TeamspaceRow } from "../../access.ts";
import { spaceName, teamspacesShown } from "../../spaces.ts";
import { audienceChange } from "./arrange.ts";
import type { Audience, Space } from "./arrange.ts";

export type MoveReads = {
  access(id: string): Promise<DocumentAccess | undefined>;
  teamspaces(): Promise<readonly TeamspaceRow[]>;
};

// To a page, or to the top level of a section: a teamspace, or null for the person's own.
export type MoveTarget = { parentId: string } | { teamspaceId: string | null };

export const TAKES_FULL =
  "Moving it there changes who can see it, which takes full access to the page.";
export const UNSENT = "The page has not been sent yet. Try again in a moment.";

export const onlyReads = (level: AccessLevelValue | null | undefined) =>
  level === "view" || level === "comment";

const sameSpace = (a: Space, b: Space) =>
  a.teamspaceId === b.teamspaceId && a.privateOwnerId === b.privateOwnerId;

// Why the server would turn a move down.
export async function moveRefusal(
  reads: Pick<MoveReads, "access">,
  id: string,
  to: MoveTarget,
): Promise<string | null> {
  if ("teamspaceId" in to) {
    const page = await reads.access(id);
    if (!page?.level) return UNSENT;
    return page.level === "full" ? null : TAKES_FULL;
  }
  const [page, target] = await Promise.all([reads.access(id), reads.access(to.parentId)]);
  if (!page || !target) return "That page is not on this device.";
  if (onlyReads(target.level)) return "You can view that page but not add to it.";
  // Another space means other people: that takes full access. A page not sent yet has no space here.
  return !sameSpace(page, target) && page.level === "edit" ? TAKES_FULL : null;
}

export async function teamspaceName(
  reads: Pick<MoveReads, "teamspaces">,
  id: string | null,
): Promise<string | null> {
  if (id === null) return null;
  const teamspaces = await reads.teamspaces();
  const found = teamspaces.find((each) => each.id === id);
  return found ? spaceName(found, teamspacesShown(teamspaces)) : null;
}

const NOWHERE: Space = { teamspaceId: null, privateOwnerId: null };

// What to ask before the move; null when the same people see the page there. `count`: of the pages that go.
export async function moveQuestion(
  reads: MoveReads,
  me: string,
  id: string,
  to: MoveTarget,
  count = 1,
): Promise<Audience | null> {
  const [from, target] = await Promise.all([
    reads.access(id),
    "parentId" in to
      ? reads.access(to.parentId)
      : { teamspaceId: to.teamspaceId, privateOwnerId: to.teamspaceId ? null : me },
  ]);
  const there = target ?? NOWHERE;
  return audienceChange(
    from ?? NOWHERE,
    there,
    me,
    await teamspaceName(reads, there.teamspaceId),
    count,
  );
}

// The refusal comes first: nobody is asked about what cannot be done.
export async function checkMove(
  reads: MoveReads,
  me: string,
  ids: readonly string[],
  to: MoveTarget,
): Promise<{ refusal: string } | { question: Audience } | null> {
  for (const id of ids) {
    const refusal = await moveRefusal(reads, id, to);
    if (refusal) return { refusal };
  }
  for (const id of ids) {
    const question = await moveQuestion(reads, me, id, to, ids.length);
    if (question) return { question };
  }
  return null;
}
