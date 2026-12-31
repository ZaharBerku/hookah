import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

import { APP_DIR, SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const run = promisify(execFile);
const GATE = join(APP_DIR, "scripts/check-public-permissions.js");
const CLOSE_SQL = readFileSync(join(APP_DIR, "scripts/close-public-permissions.sql"), "utf8");

describe("public permissions cutover gate", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let url;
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
    ({ strapi, stop, url } = await startStrapi({
      name: "permissions_gate", listen: true, env: { CUSTOMER_ACCOUNT_ENABLED: "false" },
    }));
    databaseUrl = process.env.DATABASE_URL;
  });

  after(async () => {
    await stop?.();
  });

  test("only authorized admins can count role members and reassign them on role deletion with accounts off", async () => {
    const admin = await adminClient(strapi, url);
    const restricted = await strapi.service("admin::role").create({ name: "Restricted", description: "" });
    const editor = await adminClient(strapi, url, { role: restricted.id });
    const role = await strapi.db.query("plugin::users-permissions.role").create({
      data: { name: "Temporary", type: "temporary" },
    });
    const users = strapi.db.query("plugin::users-permissions.user");
    const user = await users.create({ data: { username: "legacy-user", email: "legacy@example.test", role: role.id } });
    const paths = ["/users-permissions/roles", "/users-permissions/advanced"];
    for (const path of paths) {
      assert.equal((await fetch(url + path)).status, 401);
      assert.equal((await editor("GET", path)).status, 403);
    }
    const pages = await Promise.all(paths.map((path) => admin("GET", path)));
    assert.deepEqual(pages.map(({ status }) => status), [200, 200]);
    for (const { body } of pages) {
      assert.equal(body.roles.find(({ id }) => id === role.id).nb_users, 1);
      assert.doesNotMatch(JSON.stringify(body), /legacy-user|legacy@example/);
    }
    assert.equal(typeof pages[1].body.settings.allow_register, "boolean");
    const token = await strapi.service("admin::api-token-content-api").create({
      name: "Content", description: "", type: "full-access", lifespan: null,
    });
    const headers = { authorization: "Bearer " + token.accessKey };
    for (const path of ["/api/users", "/api/users/count", "/api/users-permissions/roles"]) {
      assert.equal((await fetch(url + path, { headers })).status, 403, path);
    }
    const remove = "/users-permissions/roles/" + role.id;
    assert.equal((await editor("DELETE", remove)).status, 403);
    assert.equal((await admin("DELETE", remove)).status, 200);
    const moved = await users.findOne({ where: { id: user.id }, populate: ["role"] });
    assert.equal(moved.role.type, "public");
    const listing = await admin("GET", "/content-manager/collection-types/plugin::users-permissions.user");
    assert.ok([403, 404].includes(listing.status));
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
