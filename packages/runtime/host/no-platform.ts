// Fails the portable check when the types of a platform got in, as by an import whose package brings
// `@types/node` along: every global would be allowed then, and nothing found.
// @ts-expect-error No Node
export type NoNode = typeof process;
// @ts-expect-error No Bun
export type NoBun = typeof Bun;
// @ts-expect-error No page
export type NoPage = typeof document;
