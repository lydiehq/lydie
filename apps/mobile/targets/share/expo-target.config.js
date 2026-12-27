/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "share",
  name: "LydieShare",
  // Under the icon in the share sheet.
  displayName: config.name,
  bundleIdentifier: ".share",
  deploymentTarget: "16.4",
  frameworks: ["SwiftUI", "LinkPresentation", "ImageIO", "UniformTypeIdentifiers"],
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
});
