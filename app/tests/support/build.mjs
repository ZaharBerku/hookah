import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("../..", import.meta.url));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

export const freshBuildDir = (t) => {
  const buildDir = join(appRoot, ".next");
  if (!existsSync(join(buildDir, "BUILD_ID"))) {
    t.skip("no production build output");
    return null;
  }
  const buildTime = statSync(join(buildDir, "BUILD_ID")).mtimeMs;
  const sourceTime = Math.max(
    ...walk(join(appRoot, "src")).map((path) => statSync(path).mtimeMs),
    statSync(join(appRoot, "next.config.mjs")).mtimeMs,
    statSync(join(appRoot, "package.json")).mtimeMs
  );
  if (sourceTime > buildTime) {
    t.skip("production build is older than the source");
    return null;
  }
  return buildDir;
};
