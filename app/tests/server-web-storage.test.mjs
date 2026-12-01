import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

import { freshBuildDir } from "./support/build.mjs";

test("the order route loads without touching Node's localStorage", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  const route = join(buildDir, "server/app/api/sendOrder/route.js");
  const { status, stderr } = spawnSync(
    process.execPath,
    ["-e", `require(${JSON.stringify(route)})`],
    { cwd: join(buildDir, "server"), encoding: "utf8" }
  );
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /localStorage/);
});
