import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

import { APP_DIR, SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const run = promisify(execFile);
const GATE = join(APP_DIR, "scripts/check-public-permissions.js");
const CLOSE_SQL = readFileSync(join(APP_DIR, "scripts/close-public-permissions.sql"), "utf8");

describe("public permissions cutover gate", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let databaseUrl;

  const gate = () =>
    run(process.execPath, [GATE], {
      cwd: APP_DIR,
      env: { PATH: process.env.PATH, DATABASE_CLIENT: "postgres", DATABASE_URL: databaseUrl, DATABASE_SSL: "false" },
    }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      ({ code, stdout, stderr }) => ({ code, stdout, stderr })
    );

  const grant = async (type, action) => {
    const role = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type } });
    return strapi.db.query("plugin::users-permissions.permission").create({ data: { action, role: role.id } });
  };

  const signUps = async (allowed) => {
    const store = strapi.store({ type: "plugin", name: "users-permissions" });
    await store.set({ key: "advanced", value: { ...(await store.get({ key: "advanced" })), allow_register: allowed } });
  };

  before(async () => {
    ({ strapi, stop } = await startStrapi({ name: "permissions_gate" }));
    databaseUrl = process.env.DATABASE_URL;
  });

  after(async () => {
    await stop?.();
  });

  test("fails on open roles and sign-ups, passes once they are closed, and fails again on any new grant", async () => {
    await grant("public", "plugin::i18n.locales.listLocales");
    await grant("public", "plugin::upload.content-api.upload");
    await grant("authenticated", "api::product.product.update");
    await signUps(true);

    const open = await gate();
    assert.equal(open.code, 1, open.stdout + open.stderr);
    assert.match(open.stderr, /role "public" holds plugin::upload\.content-api\.upload/);
    assert.match(open.stderr, /role "authenticated" holds api::product\.product\.update/);
    assert.match(open.stderr, /sign-ups are enabled/);
    assert.doesNotMatch(open.stderr, /listLocales/);

    await strapi.db.connection.raw(CLOSE_SQL.replace(/^\s*(begin|commit);\s*$/gim, ""));
    const closed = await gate();
    assert.equal(closed.code, 0, closed.stdout + closed.stderr);
    assert.match(closed.stdout, /PASS/);
    const kept = await strapi.db.query("plugin::users-permissions.permission").findMany({
      where: { role: { type: "public" } },
      select: ["action"],
    });
    assert.deepEqual(kept.map((permission) => permission.action), ["plugin::i18n.locales.listLocales"]);

    await grant("public", "api::order.order.create");
    const reopened = await gate();
    assert.equal(reopened.code, 1);
    assert.match(reopened.stderr, /role "public" holds api::order\.order\.create/);
  });
});
