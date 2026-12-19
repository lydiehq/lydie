// Adds PlumeKit to the Podfile. It is the editor's Swift code, in packages/plume: a pod of its
// own with no React Native in it, which the Expo module in modules/plume wraps.
const { withPodfile } = require("expo/config-plugins");

const ANCHOR = "use_expo_modules!\n";
const POD = "  pod 'PlumeKit', :path => '../../../packages/plume/native/ios'\n";

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    const { contents } = podfile.modResults;
    if (contents.includes("pod 'PlumeKit'")) return podfile;
    if (!contents.includes(ANCHOR)) throw new Error("No use_expo_modules! in the Podfile");
    podfile.modResults.contents = contents.replace(ANCHOR, `${ANCHOR}${POD}`);
    return podfile;
  });
