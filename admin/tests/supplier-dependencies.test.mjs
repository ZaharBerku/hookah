import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../src/", import.meta.url));
const loadedFiles = () =>
  Object.keys(require.cache)
    .filter((file) => file.startsWith(root))
    .map((file) => file.slice(root.length).replaceAll("\\", "/"));

require("../src/reviews/telegram.js");
require("../src/order-report/suppliers.js");
const beforeMonitoring = loadedFiles();

test("review moderation and order reporting load without supplier monitoring", () => {
  assert.ok(beforeMonitoring.includes("reviews/telegram.js"));
  assert.ok(beforeMonitoring.includes("order-report/suppliers.js"));
  assert.ok(beforeMonitoring.includes("supplier-links/ranking.js"));
  assert.deepEqual(beforeMonitoring.filter((file) => file.startsWith("supplier-watch/")), []);
});

test("ranking links for reports, prices and legacy fields does not load the supplier link API", () => {
  require("../src/supplier-watch/diff.js");
  require("../src/supplier-watch/legacy-links.js");
  const loaded = loadedFiles();
  assert.ok(loaded.includes("supplier-watch/diff.js"));
  assert.ok(loaded.includes("supplier-watch/legacy-links.js"));
  assert.deepEqual(loaded.filter((file) => file.startsWith("api/supplier-link/")), []);
});
