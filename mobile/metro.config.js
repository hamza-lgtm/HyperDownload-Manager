const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "..");
const sharedDir = path.resolve(workspaceRoot, "shared");

const config = getDefaultConfig(projectRoot);

// Allow Metro to watch and resolve the shared cross-platform core
config.watchFolders = [sharedDir];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, "node_modules")];
config.resolver.extraNodeModules = {
  "@shared": sharedDir,
};

module.exports = config;
