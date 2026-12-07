import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, TEST_PG_URL, dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  INTENTS_PER_PASS,
  MAX_ROWS,
  TABLE,
  acknowledgeDelivery,
  deliveryBody,
  ensureStorefrontDelivery,
  loadPending,
  publishForDelivery,
  publishIntents,
  publishOrderIntents,
  recordIntent,
} = require("../src/storefront/delivery.js");
const { mergeChanges, readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");

const product = (odId) => ({ odId, compositeId: `${odId}-item` });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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

  const insertRow = (revision, epoch, odId) =>
    strapi.db.connection(TABLE).insert({
      revision,
      epoch,
      scope: JSON.stringify({ products: [product(odId)] }),
      created_at: new Date(),
    });

  // What the storefront receives until nothing is pending: one body per delivery, acknowledged by id.
  const drain = async (first) => {
    const bodies = [];
    for (let pending = first ?? (await loadPending(strapi)); pending; pending = await loadPending(strapi)) {
      bodies.push(deliveryBody(pending));
      await acknowledgeDelivery(strapi, pending);
    }
    return bodies;
  };

  const readsOf = async (work) => {
    const reads = [];
    const listener = (response, query) => {
      if (query.sql.includes(TABLE) && /^\s*select/i.test(query.sql)) {
        reads.push({ sql: query.sql, rows: Array.isArray(response) ? response.length : response?.rows?.length });
      }
    };
    strapi.db.connection.on("query-response", listener);
    try {
      await work();
    } finally {
      strapi.db.connection.off("query-response", listener);
    }
    return reads;
  };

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

  test("a union of several pending publications keeps the variant groups of each", async () => {
    const pendingRow = (revision, odId, groups) => ({
      revision,
      epoch: "e",
      scope: JSON.stringify({ products: [product(odId)], ...(groups && { groups }) }),
      created_at: new Date(),
    });
    await strapi.db.connection(TABLE).insert([
      pendingRow(50, 8, ["tobacco:swipe"]),
      pendingRow(51, 9),
      pendingRow(52, 10, ["tobacco:darkside"]),
    ]);
    assert.deepEqual(deliveryBody(await loadPending(strapi)), {
      revision: 52,
      epoch: "e",
      products: [product(8), product(9), product(10)],
      groups: ["tobacco:darkside", "tobacco:swipe"],
    });

    await strapi.db.connection(TABLE).delete();
    const many = [pendingRow(100, 1, ["tobacco:swipe"])];
    for (let index = 1; index <= MAX_ROWS; index += 1) many.push(pendingRow(100 + index, index + 1));
    await strapi.db.connection(TABLE).insert(many);
    const folded = await loadPending(strapi);
    assert.equal((await rows()).length, 2, "the oldest rows fold into one");
    assert.deepEqual(folded.scope.groups, ["tobacco:swipe"]);
    assert.deepEqual(JSON.parse((await rows())[0].scope).groups, ["tobacco:swipe"]);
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

  test("each recorded intent becomes a publication of its own, once, and one delivery carries both", async () => {
    const before = await readCatalogState(strapi);
    await recordIntent(strapi, { products: [product(5)] }, { orderId: 41 });
    await recordIntent(strapi, { products: [product(6)] }, { orderId: 42 });
    assert.equal(await loadPending(strapi), null, "an intent is not delivered before it is published");
    assert.equal(await publishIntents(strapi), 2);
    assert.equal(await publishIntents(strapi), 0);
    const state = await readCatalogState(strapi);
    assert.equal(state.revision, before.revision + 2, "one revision per stock move");
    assert.deepEqual(
      (await rows()).map((row) => [Number(row.revision), JSON.parse(row.scope)]),
      [
        [before.revision + 1, { products: [product(5)] }],
        [before.revision + 2, { products: [product(6)] }],
      ]
    );
    assert.deepEqual(deliveryBody(await loadPending(strapi)), {
      revision: state.revision,
      epoch: state.epoch,
      products: [product(5), product(6)],
    });
  });

  test("one pass publishes a bounded number of intents", async () => {
    const before = await readCatalogState(strapi);
    for (let index = 1; index <= INTENTS_PER_PASS + 3; index += 1) {
      await recordIntent(strapi, { products: [product(index)] });
    }
    assert.equal(await publishIntents(strapi), INTENTS_PER_PASS);
    assert.equal(await publishIntents(strapi), 3);
    assert.equal(await publishIntents(strapi), 0);
    assert.equal((await readCatalogState(strapi)).revision, before.revision + INTENTS_PER_PASS + 3);
  });

  test("many undelivered publications fold into the newest of them, which keeps its revision", async () => {
    const published = [];
    for (let index = 1; index <= MAX_ROWS + 3; index += 1) {
      published.push(await publishForDelivery(strapi, { products: [product(index)] }));
    }
    const pending = await loadPending(strapi);
    const left = await rows();
    assert.equal(left.length, 4, "the oldest rows fold into one");
    assert.deepEqual(
      left.map((row) => Number(row.revision)),
      published.slice(MAX_ROWS - 1).map(({ state }) => state.revision)
    );
    assert.deepEqual(pending.ids, left.map(({ id }) => id));
    assert.equal(pending.revision, published.at(-1).state.revision);
    const expected = published.map(({ scope }) => scope).reduce(mergeChanges);
    assert.deepEqual(pending.scope, expected);
    assert.deepEqual(await drain(pending), [deliveryBody(pending)]);
  });

  test("a fold keeps the highest revision of the latest history it covers", async () => {
    // Rows out of publication order, as an earlier fold could leave them: the newest row has the
    // oldest revision of its history.
    await insertRow(900, "earlier", 1);
    await insertRow(521, "current", 2);
    for (let index = 0; index < MAX_ROWS - 1; index += 1) await insertRow(400 + index, "current", 3);
    await insertRow(457, "current", 4);
    const pending = await loadPending(strapi);
    assert.equal(pending.epoch, "current");
    assert.equal(pending.revision, 521);
    const [folded] = await rows();
    assert.equal(Number(folded.revision), 521);
    assert.equal(folded.epoch, "current");
    assert.deepEqual(
      deliveryBody(pending).products.map(({ odId }) => odId),
      [1, 2, 3, 4]
    );
  });

  test("loading publications reads a bounded number of rows", async () => {
    for (let index = 0; index < 4 * MAX_ROWS + 1; index += 1) {
      await publishForDelivery(strapi, { products: [product((index % 5) + 1)] });
    }
    let pending;
    const reads = await readsOf(async () => {
      pending = await loadPending(strapi);
    });
    assert.ok(reads.length > 0);
    for (const read of reads) assert.ok(read.rows <= MAX_ROWS + 1, `${read.rows} rows: ${read.sql}`);
    assert.equal(pending.more, true, "the rest waits for the next pass");
    const bodies = await drain(pending);
    assert.ok(bodies.length > 1);
    assert.equal(bodies.at(-1).revision, (await readCatalogState(strapi)).revision);
    assert.deepEqual(await rows(), []);
  });

  test(
    "a fold never removes a publication it did not read",
    { skip: dialect !== "postgres" && "row locks need PostgreSQL" },
    async () => {
      await publishForDelivery(strapi, { products: [product(1)] });
      for (let index = 0; index < MAX_ROWS; index += 1) {
        await publishForDelivery(strapi, { products: [product(2)] });
      }
      const folded = Promise.withResolvers();
      const release = Promise.withResolvers();
      const first = strapi.db.transaction(async () => {
        await loadPending(strapi);
        folded.resolve();
        await release.promise;
      });
      await folded.promise;
      for (let index = 0; index < MAX_ROWS + 1; index += 1) {
        await publishForDelivery(strapi, { products: [product(3)] });
      }
      const second = loadPending(strapi);
      // The second pass reaches the rows the first one holds before the first one commits.
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const { rows: waiting } = await strapi.db.connection.raw(
          "select 1 from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0"
        );
        if (waiting.length) break;
        await sleep(20);
      }
      release.resolve();
      await first;
      const bodies = await drain(await second);
      const delivered = bodies.map(({ revision, epoch, ...scope }) => scope).reduce(mergeChanges);
      assert.ok(
        delivered.all || delivered.products.some(({ odId }) => odId === 1),
        "the sale that was folded first reaches the storefront"
      );
      assert.equal(bodies.at(-1).revision, (await readCatalogState(strapi)).revision);
      assert.deepEqual(await rows(), []);
    }
  );

  test(
    "the lookups of open intents read no other rows",
    { skip: dialect !== "postgres" && "query plans need PostgreSQL" },
    async () => {
      for (let index = 0; index < 4 * MAX_ROWS + 1; index += 1) {
        await insertRow(index + 1, "e", 1);
      }
      await strapi.db.connection.raw(`analyze "${TABLE}"`);
      const plans = [];
      const listener = (_response, query) => {
        if (query.sql.includes(TABLE) && /"revision" is null/.test(query.sql)) plans.push(query);
      };
      strapi.db.connection.on("query-response", listener);
      try {
        await publishIntents(strapi);
        await publishOrderIntents(strapi, 77);
      } finally {
        strapi.db.connection.off("query-response", listener);
      }
      assert.ok(plans.length >= 2);
      const { Client } = require("pg");
      const client = new Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      const nodes = (plan) => [plan, ...(plan.Plans ?? []).flatMap(nodes)];
      try {
        for (const { sql, bindings } of plans) {
          await client.query("begin");
          const { rows: explained } = await client.query(`explain (analyze, format json) ${sql}`, bindings);
          await client.query("rollback");
          const scanned = nodes(explained[0]["QUERY PLAN"][0].Plan);
          assert.ok(
            scanned.every((node) => node["Node Type"] !== "Seq Scan" && !node["Rows Removed by Filter"]),
            `${sql}: ${JSON.stringify(scanned.map((node) => [node["Node Type"], node["Index Name"], node["Rows Removed by Filter"]]))}`
          );
        }
      } finally {
        await client.end();
      }
    }
  );

  test(
    "first starts at the same time install the table once",
    { skip: dialect !== "postgres" && "event triggers need PostgreSQL" },
    async () => {
      const { Client } = require("pg");
      await strapi.db.connection.schema.dropTable(TABLE);
      const gate = new Client({ connectionString: process.env.DATABASE_URL });
      await gate.connect();
      try {
        await gate.query("select pg_advisory_lock(730041)");
        await gate.query(`create function hold_delivery_install() returns event_trigger language plpgsql as $$
          begin
            if lower(current_query()) like '%create table%storefront_catalog_deliveries%' then
              perform pg_advisory_xact_lock_shared(730041);
            end if;
          end $$`);
        await gate.query(
          "create event trigger hold_delivery_install on ddl_command_start when tag in ('CREATE TABLE') execute function hold_delivery_install()"
        );
        const installs = [ensureStorefrontDelivery(strapi), ensureStorefrontDelivery(strapi)].map((install) =>
          install.then(
            () => "installed",
            (error) => error.message
          )
        );
        const waiting = async () =>
          Number(
            (
              await gate.query(
                "select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike '%create table%storefront_catalog_deliveries%'"
              )
            ).rows[0].n
          );
        for (let attempt = 0; attempt < 50 && (await waiting()) < 1; attempt += 1) await sleep(20);
        await sleep(300);
        await gate.query("select pg_advisory_unlock(730041)");
        assert.deepEqual(await Promise.all(installs), ["installed", "installed"]);
      } finally {
        await gate.query("drop event trigger if exists hold_delivery_install");
        await gate.query("drop function if exists hold_delivery_install()");
        await gate.end();
      }
      await publishForDelivery(strapi, { products: [product(9)] });
      assert.equal((await rows()).length, 1);
    }
  );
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
      // Publishing the fixture products refreshes the storefront on its own.
      assert.equal(await running.db.settleTransactionHooks(5000), true);
      await storefrontNotifierIdle(running);
      storefront.requests.length = 0;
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
