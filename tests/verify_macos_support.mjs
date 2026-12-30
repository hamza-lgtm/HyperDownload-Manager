import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log("Running macOS packaging, asset, Electron, and release verification tests...\n");

test("package.json configures macOS DMG/ZIP targets for arm64 & x64 with Hardened Runtime", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf-8"));
  assert.ok(pkg.build?.mac, "build.mac configuration missing");
  assert.equal(pkg.build.mac.icon, "build/icon.icns");
  assert.equal(pkg.build.mac.hardenedRuntime, true);
  assert.equal(pkg.build.mac.entitlements, "build/entitlements.mac.plist");
  assert.equal(pkg.build.mac.entitlementsInherit, "build/entitlements.mac.inherit.plist");
  const targets = pkg.build.mac.target;
  assert.ok(Array.isArray(targets), "build.mac.target must be an array");
  const dmgTarget = targets.find((t) => t.target === "dmg");
  const zipTarget = targets.find((t) => t.target === "zip");
  assert.ok(dmgTarget && dmgTarget.arch.includes("arm64") && dmgTarget.arch.includes("x64"));
  assert.ok(zipTarget && zipTarget.arch.includes("arm64") && zipTarget.arch.includes("x64"));
  const urlSchemes = pkg.build.mac.extendInfo?.CFBundleURLTypes?.[0]?.CFBundleURLSchemes || [];
  assert.ok(urlSchemes.includes("magnet"), "magnet URL scheme must be registered in macOS Info.plist");
  assert.ok(pkg.build?.dmg?.contents?.some((c) => c.path === "/Applications"), "DMG must include /Applications link");
});

test("macOS entitlements plist files exist and declare required Hardened Runtime keys", () => {
  const mainPlist = fs.readFileSync(path.join(rootDir, "build", "entitlements.mac.plist"), "utf-8");
  const inheritPlist = fs.readFileSync(path.join(rootDir, "build", "entitlements.mac.inherit.plist"), "utf-8");
  for (const requiredKey of [
    "com.apple.security.cs.allow-jit",
    "com.apple.security.cs.allow-unsigned-executable-memory",
    "com.apple.security.cs.disable-library-validation",
    "com.apple.security.network.client",
    "com.apple.security.files.downloads.read-write",
  ]) {
    assert.ok(mainPlist.includes(requiredKey), `Missing entitlement ${requiredKey}`);
  }
  assert.ok(inheritPlist.includes("com.apple.security.inherit"), "Missing inherit entitlement");
});

test("build/icon.icns is a valid Apple ICNS container with embedded PNG entries", () => {
  const icnsPath = path.join(rootDir, "build", "icon.icns");
  assert.ok(fs.existsSync(icnsPath), "build/icon.icns does not exist");
  const buf = fs.readFileSync(icnsPath);
  assert.equal(buf.subarray(0, 4).toString("ascii"), "icns", "Invalid ICNS magic header");
  const declaredLen = buf.readUInt32BE(4);
  assert.equal(declaredLen, buf.length, "ICNS declared length does not match file size");

  let offset = 8;
  const types = [];
  while (offset < buf.length) {
    const ostype = buf.subarray(offset, offset + 4).toString("ascii");
    const entryLen = buf.readUInt32BE(offset + 4);
    assert.ok(entryLen > 8 && offset + entryLen <= buf.length, `Malformed ICNS entry ${ostype}`);
    const pngSig = buf.subarray(offset + 8, offset + 16);
    assert.equal(pngSig.toString("hex"), "89504e470d0a1a0a", `Entry ${ostype} must contain valid PNG bytes`);
    types.push(ostype);
    offset += entryLen;
  }
  assert.ok(types.length >= 2, `Expected multiple ICNS icon representations, got ${types.join(",")}`);
});

test("macOS menu bar template icons (1x and @2x) and app icon PNG exist with valid PNG signatures", () => {
  for (const fname of ["icon.png", "icon.ico", "icon.svg", "trayTemplate.png", "trayTemplate@2x.png"]) {
    const full = path.join(rootDir, "build", fname);
    assert.ok(fs.existsSync(full), `Missing build/${fname}`);
    if (fname.endsWith(".png")) {
      const sig = fs.readFileSync(full).subarray(0, 8).toString("hex");
      assert.equal(sig, "89504e470d0a1a0a", `Invalid PNG header in build/${fname}`);
    }
  }
});

test("Compiled Electron main & preload bundles exist and include macOS menu, Dock, and Python 3 parity", () => {
  const mainJs = fs.readFileSync(path.join(rootDir, "dist-electron", "main.js"), "utf-8");
  const preloadJs = fs.readFileSync(path.join(rootDir, "dist-electron", "preload.js"), "utf-8");
  assert.ok(mainJs.includes("setupMacApplicationMenu"), "Missing macOS application menu setup");
  assert.ok(mainJs.includes("trayTemplate.png"), "Missing macOS menu bar template icon lookup");
  assert.ok(mainJs.includes("/opt/homebrew/bin/python3"), "Missing macOS Python 3 resolution");
  assert.ok(mainJs.includes("pendingDeepLinkUrl"), "Missing cold-launch open-url buffering");
  assert.ok(mainJs.includes("setWindowOpenHandler"), "Missing external link security handler");
  assert.ok(preloadJs.includes("onMenuAction"), "Missing menu action preload bridge");
  assert.ok(preloadJs.includes("platform: process.platform"), "Missing platform property in preload");
});

test("GitHub Actions release workflow builds and verifies both macOS (arm64 + x64) and Windows", () => {
  const yml = fs.readFileSync(path.join(rootDir, ".github", "workflows", "release.yml"), "utf-8");
  assert.ok(yml.includes("build-macos:"), "Missing build-macos job");
  assert.ok(yml.includes("macos-latest"), "Missing Apple Silicon macos-latest runner");
  assert.ok(yml.includes("macos-15-intel"), "Missing Intel macos-15-intel runner");
  assert.ok(yml.includes("conda-forge"), "Missing conda-forge prebuilt libtorrent setup for macOS");
  assert.ok(yml.includes("electron-builder --mac"), "Missing macOS electron-builder packaging step");
  assert.ok(yml.includes("__HDM_IPC_READY__"), "Missing macOS bundled backend smoke test");
  assert.ok(yml.includes("SHA256SUMS.txt"), "Missing release checksum generation");
});

if (!process.exitCode) {
  console.log(`\nAll ${passed} macOS verification tests passed.`);
}
