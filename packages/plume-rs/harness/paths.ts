const PATH = /(?<![\w.@-])(?:file:\/\/)?(?:\/[^\s/():"'<>]+){2,}/g;
const OURS = /^.*\/plume-\w+-\d+-\w+\/(?:\d+\/)?/;

/** An error's text without the folders of the machine it was made on: what is saved may be committed. */
export const withoutPaths = (text: string) =>
  text.replace(PATH, (path) => {
    if (OURS.test(path)) return path.replace(OURS, "");
    const known = Math.max(path.lastIndexOf("/node_modules/"), path.lastIndexOf("/packages/"));
    return path.slice((known < 0 ? path.lastIndexOf("/") : known) + 1);
  });
