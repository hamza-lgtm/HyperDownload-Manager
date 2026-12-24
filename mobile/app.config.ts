import type { ExpoConfig } from "expo/config";

const config: ExpoConfig = {
  name: "HyperDownload Manager",
  slug: "hyperdownload-manager",
  version: "1.0.0",
  orientation: "portrait",
  userInterfaceStyle: "dark",
  backgroundColor: "#090d16",
  scheme: ["hyperdownload", "magnet"],
  splash: {
    backgroundColor: "#090d16",
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: "com.hyperdownload.mobile",
    infoPlist: {
      NSFaceIDUsageDescription:
        "Use Face ID to unlock HyperDownload Manager and protect your download sessions.",
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: false,
      },
    },
  },
  android: {
    package: "com.hyperdownload.mobile",
    allowBackup: false,
    permissions: [
      "USE_BIOMETRIC",
      "USE_FINGERPRINT",
      "POST_NOTIFICATIONS",
      "INTERNET",
    ],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: false,
        data: [
          {
            scheme: "hyperdownload",
          },
          {
            scheme: "magnet",
          },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  plugins: [
    "./plugins/withSecurityHardening.js",
    "expo-secure-store",
    [
      "expo-local-authentication",
      {
        faceIDPermission:
          "Allow HyperDownload Manager to use Face ID to protect your sessions and downloads.",
      },
    ],
    "expo-notifications",
  ],
};

export default config;
