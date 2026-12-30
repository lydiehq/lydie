// Builds op-sqlite with FTS5 on iOS, which the search index needs. op-sqlite's podspec reads its
// "op-sqlite" settings from the first package.json above node_modules: the install root's, not this
// app's (Android reads this app's). A plugin keeps the setting with the app.
const { withPodfile } = require("expo/config-plugins");

const ANCHOR = "post_install do |installer|\n";

const SETTINGS = `
    installer.pods_project.targets.each do |target|
      next unless target.name == 'op-sqlite'
      target.build_configurations.each do |build|
        build.build_settings['GCC_PREPROCESSOR_DEFINITIONS'] = ['$(inherited)', 'SQLITE_ENABLE_FTS5=1']
      end
    end
`;

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    const { contents } = podfile.modResults;
    if (contents.includes("SQLITE_ENABLE_FTS5")) return podfile;
    if (!contents.includes(ANCHOR)) throw new Error("No post_install in the Podfile");
    podfile.modResults.contents = contents.replace(ANCHOR, `${ANCHOR}${SETTINGS}`);
    return podfile;
  });
