import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const loadedFrom = (directory) => {
  const root = fileURLToPath(new URL(`../src/${directory}/`, import.meta.url));
  return Object.keys(require.cache).filter((file) => file.startsWith(root));
};

require("../src/reviews/telegram.js");
require("../src/order-report/suppliers.js");
const monitoring = loadedFrom("supplier-watch");

test("review moderation and order reporting load without supplier monitoring", () => {
  assert.deepEqual(monitoring, []);
});

test("ranking links for reports, prices and legacy fields does not load the supplier link API", () => {
  require("../src/supplier-watch/diff.js");
  require("../src/supplier-watch/legacy-links.js");
  assert.deepEqual(loadedFrom("api/supplier-link"), []);
});
