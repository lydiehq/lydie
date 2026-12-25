// Apps built with the iOS 27 SDK must use the scene-based life cycle, or UIKit stops them at launch
// ("UIScene life cycle is required for apps built with this SDK"). Expo 57 ships the scene delegate
// (`EXExpoAppSceneDelegate`) but its project template does not use it yet; this gives the generated
// project the shape of Expo 58's template. Remove it with the upgrade to SDK 58.
const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

const CLASS = "class AppDelegate: ExpoAppDelegate {";
// The scene delegate makes the window and starts React Native in it.
const START = /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow[\s\S]*?#endif\n/;

module.exports = (config) =>
  withInfoPlist(
    withAppDelegate(config, (appDelegate) => {
      const { contents } = appDelegate.modResults;
      if (contents.includes("ExpoReactNativeFactoryProvider")) return appDelegate;
      if (!contents.includes(CLASS) || !START.test(contents)) {
        throw new Error("AppDelegate.swift is not the shape with-scene-lifecycle expects");
      }
      appDelegate.modResults.contents = contents
        .replace(CLASS, "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {")
        .replace(START, "\n");
      return appDelegate;
    }),
    (plist) => {
      plist.modResults.UIApplicationSceneManifest = {
        UIApplicationSupportsMultipleScenes: false,
        UISceneConfigurations: {
          UIWindowSceneSessionRoleApplication: [
            {
              UISceneConfigurationName: "Default Configuration",
              UISceneDelegateClassName: "EXExpoAppSceneDelegate",
            },
          ],
        },
      };
      return plist;
    },
  );
