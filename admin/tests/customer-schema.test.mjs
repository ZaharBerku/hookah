import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { APP_DIR, SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { USER, digest } from "./support/customer.mjs";

const require = createRequire(import.meta.url);
const extension = new URL("../src/extensions/users-permissions/strapi-server.js", import.meta.url);
const legacy = [
  { username: "original", email: "first@example.test" },
  { username: "original", email: "second@example.test" },
  { username: "ORIGINAL", email: "SECOND@example.test" },
  { username: "FIRST@example.test", email: "third@example.test" },
  { username: "fourth@example.test", email: "fourth@example.test" },
  { username: "extra", email: "fifth@example.test" },
  { username: " EXTRA ", email: "sixth@example.test" },
];

describe("customer login schema upgrades", { skip: SKIP_REASON }, () => {
  let initial;
  before(async () => {
    // Boot the stock Users & Permissions schema that preceded the account extension.
    const hook = registerHooks({
      load(url, context, next) {
        if (url !== extension.href) return next(url, context);
        return { format: "commonjs", source: "module.exports = plugin => plugin", shortCircuit: true };
      },
    });
    try {
      initial = await startStrapi({
        name: "customer_upgrade",
        env: {
          CUSTOMER_ACCOUNT_ENABLED: "false", CUSTOMER_ACCOUNT_SECRET: digest(),
          CUSTOMER_EMAIL_FROM: "shop@example.test", CUSTOMER_SMTP_HOST: "127.0.0.1", CUSTOMER_SMTP_PORT: "1",
        },
      });
    } finally {
      hook.deregister();
    }
    const db = initial.strapi.db.connection;
    assert.equal(await db.schema.hasColumn("up_users", "customer_login"), false);
    await db("up_users").insert(legacy.map((row) => ({ ...row, document_id: digest().slice(0, 24) })));
  });
  after(() => initial?.stop());

  test("the read-only preflight reports duplicate and cross-field logins without identifiers", async () => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(APP_DIR, "scripts/check-customer-logins.js")]);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      users: 7, duplicateUsernames: 1, normalizedDuplicateUsernames: 2,
      normalizedDuplicateEmails: 1, ambiguousLogins: 4,
    });
    assert.deepEqual(await initial.strapi.db.connection("up_users").orderBy("id").select("username", "email"), legacy);
  });

  test("old duplicate usernames survive disabled, enabled and disabled boots with unique customer logins", async () => {
    const { createStrapi } = require("@strapi/strapi");
    const { enabled: accountsEnabled } = require("../src/customer-account/types");
    await initial.strapi.destroy();
    const login = "managed@example.test";
    let registered = false;
    for (const enabled of [false, true, false]) {
      process.env.CUSTOMER_ACCOUNT_ENABLED = String(enabled);
      const strapi = createStrapi({ appDir: APP_DIR, distDir: APP_DIR });
      strapi.log.level = "error";
      try {
        await strapi.load();
        assert.equal(accountsEnabled(strapi), enabled);
        const db = strapi.db.connection;
        const users = db("up_users").whereNull("customer_login");
        assert.deepEqual(await users.orderBy("id").select("username", "email"), legacy);
        assert.equal(strapi.contentType(USER).attributes.customerLogin.private, true);
        if (enabled) {
          await db("up_users").insert({ username: login, email: login, customer_login: login });
          registered = true;
        }
        const managed = await db("up_users").whereNotNull("customer_login").pluck("customer_login");
        assert.deepEqual(managed, registered ? [login] : []);
        if (!registered) continue;
        await assert.rejects(db("up_users").insert({
          username: "another", email: "another@example.test", customer_login: login,
        }), { code: "23505" });
      } finally {
        await strapi.destroy();
      }
    }
  });
});
