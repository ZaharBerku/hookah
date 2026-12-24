import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { getRegistry } = require("../src/net/request-gate.js");

const LANES = {
  checkout: ["/graphql?storefront=checkout", "POST"],
  catalog: ["/graphql?storefront=catalog", "POST"],
  state: ["/api/storefront/catalog-state", "GET"],
};

describe("the storefront lanes of a running CMS whose gate only logs", { skip: SKIP_REASON }, () => {
  let app;

  before(async () => {
    app = await startStrapi({
      name: "storefront_lanes",
      listen: true,
      env: { REQUEST_GATE_MODE: "log", STOREFRONT_REVALIDATE_URL: "" },
    });
    const role = await app.strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "public" } });
    // With a permission of its own the public role can run GraphQL.
    for (const action of ["api::brand.brand.find", "api::product.product.find"]) {
      await app.strapi.db.query("plugin::users-permissions.permission").create({ data: { action, role: role.id } });
    }
  });

  after(() => app?.stop());

  const send = async ([path, method], bearer) => {
    const response = await fetch(app.url + path, {
      method,
      headers: { "content-type": "application/json", ...(bearer && { authorization: `Bearer ${bearer}` }) },
      ...(method === "POST" && { body: JSON.stringify({ query: "{ __typename }" }) }),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };

  test("anonymous requests get a 401 and take no place from the storefront's own reads", async (t) => {
    assert.equal((await send(["/graphql", "POST"])).status, 200);
    const authenticate = t.mock.method(app.strapi.auth, "authenticate");
    for (const [name, lane] of Object.entries(LANES)) {
      const { accessKey } = await app.strapi.service("admin::api-token-content-api").create({
        name: `Shop ${name}`,
        type: "custom",
        lifespan: null,
        permissions: ["api::brand.brand.find", "api::product.product.find"],
      });
      const registry = getRegistry(app.strapi);
      assert.equal(registry.isKnown(accessKey), false);
      const flood = Array.from({ length: 20 }, () => send(lane));
      // One read runs and four wait in the checkout lane: these fill it.
      const reads = Array.from({ length: 5 }, () => send(lane, accessKey));
      for (const { status, headers, body } of await Promise.all(flood)) {
        assert.deepEqual([status, headers.get("cache-control")], [401, "no-store"], name);
        assert.equal(body.error.name, "UnauthorizedError", name);
        assert.equal(headers.has("x-request-not-started"), false, name);
      }
      for (const { status } of await Promise.all(reads)) assert.equal(status, 200, name);
      assert.equal(registry.isKnown(accessKey), true, name);
    }
    const tokens = authenticate.mock.calls.map(({ arguments: [ctx] }) => ctx.request.header.authorization);
    assert.ok(tokens.length > 0);
    assert.ok(tokens.every(Boolean));
  });
});
