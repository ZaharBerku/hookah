import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { buildOrderMessages } = load(resolve(src, "lib/orderMessage.ts"));

const cases = JSON.parse(
  readFileSync(
    new URL(
      "../../admin/tests/fixtures/order-telegram/order-posts.json",
      import.meta.url
    ),
    "utf8"
  )
);

for (const { name, input, messages } of cases) {
  test(`storefront order text matches the admin fixture: ${name}`, () => {
    assert.deepEqual(buildOrderMessages(input), messages);
  });
}
