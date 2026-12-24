const { withAndroidManifest } = require("expo/config-plugins");

/**
 * Enforces Android network & backup security hardening in AndroidManifest.xml:
 * - android:usesCleartextTraffic="false"
 * - android:allowBackup="false"
 */
function withSecurityHardening(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    if (manifest && Array.isArray(manifest.application) && manifest.application[0]) {
      const appAttrs = manifest.application[0].$ || {};
      appAttrs["android:usesCleartextTraffic"] = "false";
      appAttrs["android:allowBackup"] = "false";
      manifest.application[0].$ = appAttrs;
    }
    return modConfig;
  });
}

module.exports = withSecurityHardening;
