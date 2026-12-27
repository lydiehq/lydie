// The development variant has its own name, scheme and bundle identifier, so it can be installed
// beside the released app.
const isDevelopment = process.env.APP_VARIANT === "development";

module.exports = ({ config }) =>
  isDevelopment
    ? {
        ...config,
        name: "Lydie Dev",
        scheme: "lydie-dev",
        icon: "./assets/icon-dev.png",
        ios: {
          ...config.ios,
          bundleIdentifier: "co.lydie.app.dev",
          entitlements: {
            ...config.ios.entitlements,
            // The extensions find it by their own bundle identifier (targets/).
            "com.apple.security.application-groups": ["group.co.lydie.app.dev"],
          },
        },
        android: { ...config.android, package: "co.lydie.app.dev" },
      }
    : config;
