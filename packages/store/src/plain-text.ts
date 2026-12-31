// Gives the pages that are in the search index as Markdown their words (derived.ts), a few at a time after the
// workspace has opened. Every batch commits on its own, so closing in the middle loses nothing.
import type { CommonPowerSyncDatabase } from "@powersync/common";

export type PlainTextOptions = {
  textOf: (markdown: string) => string;
  isStopped: () => boolean;
  // Given what ends the pause that begins.
  onPause?: (end: () => void) => void;
};

// Parsing is what takes time, on the thread the app draws on in a browser.
const BATCH_CHARS = 16_000;
const BATCH_PAGES = 50;

// As long as the batch took: half of the time is the app's.
const pause = (ms: number, onPause?: (end: () => void) => void) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(16, ms));
    (timer as { unref?: () => void }).unref?.();
    onPause?.(() => {
      clearTimeout(timer);
      resolve();
    });
  });

// One that cannot be read stays as it is written.
function wordsOf(markdown: string, textOf: (markdown: string) => string): string {
  try {
    return textOf(markdown);
  } catch {
    return markdown;
  }
}

export async function indexPlainText(
  db: CommonPowerSyncDatabase,
  { textOf, isStopped, onPause }: PlainTextOptions,
): Promise<number> {
  let done = 0;
  // The newest first: those are looked for.
  let before = Number.MAX_SAFE_INTEGER;
  while (!isStopped()) {
    const started = performance.now();
    const marked = await db.getAll<{ id: number; doc: string; size: number }>(
      `SELECT m.rowid AS id, m.doc_id AS doc, coalesce(length(b.markdown), 0) AS size
       FROM search_map m LEFT JOIN document_bodies b ON b.id = m.doc_id
       WHERE m.plain = 0 AND m.rowid < ? ORDER BY m.rowid DESC LIMIT ?`,
      [before, BATCH_PAGES],
    );
    if (marked.length === 0) return done;
    let chars = 0;
    const batch = marked.filter(({ size }, i) => (chars += size) <= BATCH_CHARS || i === 0);
    before = batch.at(-1)!.id;
    const bodies = await db.getAll<{ id: string; markdown: string; version: string }>(
      `SELECT id, markdown, version FROM document_bodies
       WHERE id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(batch.map(({ doc }) => doc))],
    );
    const words = bodies.map(({ id, markdown, version }) => ({
      id,
      version,
      words: wordsOf(markdown ?? "", textOf),
    }));
    await db.writeTransaction(async (tx) => {
      // Not one that was saved meanwhile: it has its words, or waits for them again.
      const still = `m.plain = 0 AND EXISTS (SELECT 1 FROM document_bodies b
        WHERE b.id = m.doc_id AND b.version IS u.value ->> 'version')`;
      const given = [JSON.stringify(words)];
      await tx.execute(
        `UPDATE search_fts SET body = w.words
         FROM (SELECT m.rowid AS id, u.value ->> 'words' AS words FROM json_each(?) u
               JOIN search_map m ON m.doc_id = u.value ->> 'id' WHERE ${still}) AS w
         WHERE search_fts.rowid = w.id`,
        given,
      );
      await tx.execute(
        `UPDATE search_map SET plain = 1 WHERE rowid IN (
           SELECT m.rowid FROM json_each(?) u JOIN search_map m ON m.doc_id = u.value ->> 'id'
           WHERE ${still})`,
        given,
      );
      // Pages without a body.
      await tx.execute(
        `UPDATE search_map SET plain = 1 WHERE rowid IN (SELECT value FROM json_each(?))
           AND doc_id NOT IN (SELECT id FROM document_bodies)`,
        [JSON.stringify(batch.map(({ id }) => id))],
      );
    });
    done += batch.length;
    await pause(performance.now() - started, onPause);
  }
  return done;
}
