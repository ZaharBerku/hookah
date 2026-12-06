import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, TEST_PG_URL, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  MAX_ROWS,
  TABLE,
  acknowledgeDelivery,
  deliveryBody,
  loadPending,
  publishForDelivery,
  publishIntents,
  recordIntent,
} = require("../src/storefront/delivery.js");
const { mergeChanges, readCatalogState } = require("../src/storefront/catalog-state.js");

const product = (odId) => ({ odId, compositeId: `${odId}-item` });

describe("pending storefront publications", () => {
  let app;
  let strapi;
  let rows;

  before(async () => {
    app = await startStrapi({ name: "storefront_delivery_rows", env: { STOREFRONT_REVALIDATE_URL: "" } });
    strapi = app.strapi;
    rows = () => strapi.db.connection(TABLE).orderBy("id");
  });
  beforeEach(() => strapi.db.connection(TABLE).delete());
  after(() => app?.stop());

  test("a publication stays pending until a delivery that carried it is acknowledged", async () => {
    const first = await publishForDelivery(strapi, { products: [product(1), product(2)] });
    const pending = await loadPending(strapi);
    assert.deepEqual(deliveryBody(pending), {
      revision: first.state.revision,
      epoch: first.state.epoch,
      products: [product(1), product(2)],
    });
    const second = await publishForDelivery(strapi, { products: [product(2), product(3)] });
    await acknowledgeDelivery(strapi, pending);
    assert.deepEqual(deliveryBody(await loadPending(strapi)), {
      revision: second.state.revision,
      epoch: second.state.epoch,
      products: [product(2), product(3)],
    });
    const third = await publishForDelivery(strapi, { all: true });
    assert.deepEqual(deliveryBody(await loadPending(strapi)), {
      revision: third.state.revision,
      epoch: third.state.epoch,
      all: true,
    });
    await acknowledgeDelivery(strapi, await loadPending(strapi));
    assert.equal(await loadPending(strapi), null);
    assert.deepEqual(await rows(), []);
  });

  test("the scope the catalog state returned is kept as it is", async () => {
    const scope = { products: [product(7)], groups: ["fixture-group"] };
    await strapi.db.connection(TABLE).insert({
      revision: 40,
      epoch: "e",
      scope: JSON.stringify(scope),
      created_at: new Date(),
    });
    assert.deepEqual(deliveryBody(await loadPending(strapi)), { revision: 40, epoch: "e", ...scope });
  });

  test("a publication inside a transaction commits or rolls back with it", async () => {
    const before = await readCatalogState(strapi);
    await assert.rejects(
      strapi.db.transaction(async () => {
        await publishForDelivery(strapi, { products: [product(4)] });
        throw new Error("roll back the caller");
      }),
      /roll back the caller/
    );
    assert.equal((await readCatalogState(strapi)).revision, before.revision);
    assert.deepEqual(await rows(), []);
    await strapi.db.transaction(() => publishForDelivery(strapi, { products: [product(4)] }));
    assert.equal((await readCatalogState(strapi)).revision, before.revision + 1);
    assert.equal((await rows()).length, 1);
  });

  test("recorded intents become one publication, once", async () => {
    const before = await readCatalogState(strapi);
    await recordIntent(strapi, { products: [product(5)] });
    await recordIntent(strapi, { products: [product(6)] });
    assert.equal(await loadPending(strapi), null, "an intent is not delivered before it is published");
    assert.equal(await publishIntents(strapi), 2);
    assert.equal(await publishIntents(strapi), 0);
    const state = await readCatalogState(strapi);
    assert.equal(state.revision, before.revision + 1);
    assert.deepEqual(deliveryBody(await loadPending(strapi)), {
      revision: state.revision,
      epoch: state.epoch,
      products: [product(5), product(6)],
    });
    const [row] = await rows();
    assert.equal(Number(row.revision), state.revision);
  });

  test("many undelivered publications become one row with their union", async () => {
    let last;
    for (let index = 1; index <= MAX_ROWS + 3; index += 1) {
      last = await publishForDelivery(strapi, { products: [product(index)] });
    }
    const pending = await loadPending(strapi);
    assert.equal(pending.ids.length, 1);
    assert.equal((await rows()).length, 1);
    assert.equal(pending.revision, last.state.revision);
    const expected = Array.from({ length: MAX_ROWS + 3 }, (_, index) => ({ products: [product(index + 1)] })).reduce(
      mergeChanges
    );
    assert.deepEqual(pending.scope, expected);
  });
});

const startStorefront = async () => {
  const requests = [];
  let answer = async (_entry, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, revalidatedAt: new Date().toISOString() }));
  };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const entry = { body: text ? JSON.parse(text) : undefined };
    requests.push(entry);
    await answer(entry, response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${server.address().port}/api/revalidate`,
    requests,
    answer(handler) {
      answer = handler;
    },
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
};

const dropDatabase = async (url) => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: TEST_PG_URL });
  await client.connect();
  try {
    await client.query(`drop database if exists "${new URL(url).pathname.slice(1)}" with (force)`);
  } finally {
    await client.end();
  }
};

describe("storefront delivery across a restart", { skip: SKIP_REASON }, () => {
  test("what the storefront did not acknowledge, and an intent left by an exit after the commit, go out after the next start", async () => {
    const storefront = await startStorefront();
    const env = {
      STOREFRONT_REVALIDATE_URL: storefront.url,
      STOREFRONT_REVALIDATE_SECRET: "restart-secret",
      STOREFRONT_REVALIDATE_TIMEOUT_MS: "2000",
    };
    const first = await startStrapi({ name: "storefront_delivery", listen: true, env });
    const url = process.env.DATABASE_URL;
    let running = first.strapi;
    let second;
    try {
      const f = createOrderFixtures(running);
      const coal = await f.catalog.coal();
      const bamboo = await f.catalog.bamboo();
      const ukOnly = await f.catalog.ukOnly();
      storefront.answer(async (_entry, response) => {
        response.writeHead(503, { "content-type": "text/plain" });
        response.end("temporarily unavailable");
      });
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 2 }]);
      assert.equal(await running.db.settleTransactionHooks(5000), true);
      for (let attempt = 0; attempt < 100 && storefront.requests.length < 2; attempt += 1) {
        await new Promise((done) => setTimeout(done, 20));
      }
      assert.equal(storefront.requests.length, 2);
      const lines = [coal, bamboo, ukOnly].map(({ odId, compositeId }) => ({ odId, compositeId }));
      // What an order commit leaves behind when the process exits before its publication.
      await recordIntent(running, { products: [lines[2]] });
      const before = await readCatalogState(running);
      await running.destroy();
      running = null;

      // The storefront reads the state back from the CMS, as its refresh route does.
      const reader = Promise.withResolvers();
      const delivered = Promise.withResolvers();
      storefront.requests.length = 0;
      storefront.answer(async (entry, response) => {
        const { origin, token } = await reader.promise;
        const read = await fetch(`${origin}/api/storefront/catalog-state`, {
          headers: { authorization: `Bearer ${token}` },
        });
        entry.stateRead = read.status;
        entry.stateRevision = (await read.json()).revision;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, revalidatedAt: new Date().toISOString() }));
        delivered.resolve();
      });
      second = await startStrapi({
        name: "storefront_delivery_restart",
        listen: true,
        env: { ...env, DATABASE_URL: url },
      });
      running = second.strapi;
      const { accessKey } = await running.service("admin::api-token-content-api").create({
        name: "Restart reader",
        description: "",
        type: "read-only",
        lifespan: null,
      });
      reader.resolve({ origin: second.url, token: accessKey });
      await Promise.race([
        delivered.promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("no delivery after the restart")), 5000)),
      ]);
      for (let attempt = 0; attempt < 100 && (await running.db.connection(TABLE).first()); attempt += 1) {
        await new Promise((done) => setTimeout(done, 20));
      }
      const state = await readCatalogState(running);
      assert.equal(state.revision, before.revision + 1, "the intent is published once");
      assert.equal(storefront.requests.length, 1);
      const [request] = storefront.requests;
      assert.deepEqual(request.body, { revision: state.revision, epoch: state.epoch, products: lines });
      assert.equal(request.stateRead, 200, "the storefront could read the state back from this start");
      assert.equal(request.stateRevision, state.revision);
      assert.deepEqual(await running.db.connection(TABLE).select("id"), []);
    } finally {
      if (second) await second.stop().catch(() => {});
      else await running?.destroy().catch(() => {});
      await dropDatabase(url);
      await storefront.close();
    }
  });
});
