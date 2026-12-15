// Metro config: monorepo-aware. The workspace root (web app +
// packages/contract) is watched so the shared contract package is
// bundled from source, and `@stridebot/contract/*` subpath imports
// resolve into packages/contract/src (the package's exports map is
// source-only TS, which Metro transpiles like app code).
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver = config.resolver || {};
config.resolver.sourceExts = [...new Set([...(config.resolver.sourceExts || []), "ts", "tsx"])];

const contractSrc = path.resolve(workspaceRoot, "packages/contract/src");
// The contract imports zod (declared in packages/contract). Locally it
// resolves via the web app's root node_modules (an ancestor of
// packages/), but EAS installs only mobile/ — map zod explicitly to
// mobile's own copy so cloud bundles resolve it too.
config.resolver.extraNodeModules = {
  zod: path.join(projectRoot, "node_modules/zod"),
};
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "@stridebot/contract" || moduleName.startsWith("@stridebot/contract/")) {
    const sub = moduleName === "@stridebot/contract" ? "index" : moduleName.slice("@stridebot/contract/".length);
    return {
      type: "sourceFile",
      filePath: path.join(contractSrc, `${sub}.ts`),
    };
  }
  if (defaultResolveRequest) return defaultResolveRequest(context, moduleName, platform);
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
