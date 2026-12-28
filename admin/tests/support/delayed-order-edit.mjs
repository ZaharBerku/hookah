import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { CONFIRMED, ORDER_UID } from "../order-fixtures.mjs";
import { APP_DIR, assertLocalPostgres } from "./strapi.mjs";

assert.equal(process.env.NODE_ENV, "test");
assertLocalPostgres(process.env.DATABASE_URL);
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/strapi_test_order_telegram_handler_/);
const { createStrapi } = createRequire(import.meta.url)("@strapi/strapi");
const strapi = createStrapi({ appDir: APP_DIR, distDir: APP_DIR });
strapi.log.level = "error";
strapi.orderTelegramClient = {
  async call(method, params) {
    assert.equal(strapi.db.inTransaction(), false);
    if (method === "editMessageText") {
      if (params.text.includes(CONFIRMED)) {
        const release = once(process, "message");
        process.send({ paused: true });
        await release;
      }
      process.send({ text: params.text });
    }
    return true;
  },
};
try {
  await strapi.load();
  strapi.config.set("order-telegram", { channelId: "-1001000000001", botToken: "test-token" });
  await strapi.documents(ORDER_UID).update({
    documentId: process.argv[2], data: { orderStatus: CONFIRMED },
  });
  assert.equal(await strapi.db.settleTransactionHooks(), true);
} finally {
  await strapi.destroy();
  if (process.connected) process.disconnect();
}
