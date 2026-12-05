// How an embedded app and the page around it are told apart, for `embed.ts` (in the browser) and
// `scope-css.ts` (in the build).

// On the app's box.
export const APP_ROOT = "data-lydie-app";
// On each of the body's children that the page itself put there.
export const PAGE_PART = "data-lydie-page";
