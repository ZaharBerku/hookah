import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

import {
  CANCELLED,
  PROCESSING,
  PRODUCT_UID,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { adminForm } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const addStockBase = require("../database/migrations/2026.12.01T00.00.00.001.add-product-stock-base.js");
const checkColumns = require("../database/migrations/9999.12.31T00.00.00.000.check-columns-before-strapi-5.js");

const CONTENT_MANAGER = `/content-manager/collection-types/${PRODUCT_UID}`;

describe("one stock figure per product", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let admin;
  let apiToken;
  let mcpToken;

  before(async () => {
    app = await startStrapi({ name: "product_stock", listen: true, env: { MCP_ENABLED: "true" } });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    admin = await adminClient(strapi, app.url);
    ({ accessKey: apiToken } = await strapi.service("admin::api-token").create({
      name: `stock ${randomUUID()}`,
      type: "full-access",
      lifespan: null,
    }));
    const owner = await strapi.db.query("admin::user").findOne({ where: { email: { $startsWith: "admin-" } } });
    const superAdmin = await strapi.service("admin::role").getSuperAdmin();
    const granted = await strapi.db.query("admin::permission").findMany({
      where: { role: superAdmin.id, subject: PRODUCT_UID },
    });
    ({ accessKey: mcpToken } = await strapi.service("admin::api-token-admin").create(
      {
        name: `mcp ${randomUUID()}`,
        description: "",
        lifespan: null,
        adminPermissions: granted
          .filter(({ action }) => /explorer\.(read|update|publish)$/.test(action))
          .map(({ action, properties }) => ({ action, subject: PRODUCT_UID, properties, conditions: [] })),
      },
      owner
    ));
  });
  after(() => app?.stop());

  const rowsOf = (product) =>
    f
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "number_of", "stock_base", "descriptions");

  const sameStock = async (product) => [...new Set(await stockOf(product))];

  const stockOf = async (product) => {
    const rows = await rowsOf(product);
    for (const row of rows) {
      assert.equal(row.stock_base, row.number_of, `stock_base of row ${row.id}`);
    }
    return rows.map((row) => Number(row.number_of));
  };

  const outcome = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, code: error.details?.code ?? error.code, message: error.message, error })
    );

  const openForm = async (product, locale = "uk") => {
    const response = await admin("GET", `${CONTENT_MANAGER}/${product.documentId}?locale=${locale}`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return (changes) => adminForm(strapi, PRODUCT_UID, response.body.data, changes);
  };

  const saveForm = (product, body, locale = "uk") =>
    admin("PUT", `${CONTENT_MANAGER}/${product.documentId}?locale=${locale}`, body);

  const publishForm = (product, body, locale = "uk") =>
    admin("POST", `${CONTENT_MANAGER}/${product.documentId}/actions/publish?locale=${locale}`, body);

  const api = async (path, { method = "POST", body } = {}) => {
    const response = await fetch(`${app.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  const mcp = async (method, params, id) => {
    const response = await fetch(`${app.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcpToken}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await response.text();
    const payload =
      text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("") || text;
    return JSON.parse(payload);
  };

  const callTool = async (name, args) => {
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stock", version: "0" } }, 1);
    const { result } = await mcp("tools/call", { name, arguments: args }, 2);
    return result;
  };

  const backendPid = async (trx) => (await trx.raw("select pg_backend_pid() as pid")).rows[0].pid;

  // Other sessions wait for locks as well, such as a storefront publication for the catalog state row.
  const waitForLockWaiter = async (holderPid) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const { rows } = await f.db.raw(
        `select count(*)::int as waiting from pg_stat_activity
          where wait_event_type = 'Lock' and datname = current_database()
            and query ilike '%"products"%for no key update%' and ? = any(pg_blocking_pids(pid))`,
        [holderPid]
      );
      if (rows[0].waiting > 0) return;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("nothing waited for the product rows the transaction holds");
  };

  /** Runs `work` in a transaction that stays open until `then` has started and waits for its locks. */
  const holdWhile = async (work, then) => {
    let ready;
    const started = new Promise((done) => (ready = done));
    let release;
    const gate = new Promise((done) => (release = done));
    let holderPid;
    const holder = outcome(
      strapi.db.transaction(async ({ trx }) => {
        holderPid = await backendPid(trx);
        const value = await work();
        ready();
        await gate;
        return value;
      })
    ).finally(() => ready());
    await started;
    const waiter = outcome(then());
    try {
      await waitForLockWaiter(holderPid);
    } finally {
      release();
      await Promise.all([holder, waiter]);
    }
    return { holder: await holder, waiter: await waiter };
  };

  const order = (product, quantity = 1) => f.createOrder([{ compositeId: product.compositeId, quantity }]);

  const twoProducts = async () => {
    const one = await f.catalog.coal();
    const two = await f.catalog.coal();
    return [one, two].sort((a, b) => (a.compositeId < b.compositeId ? -1 : 1));
  };

  const publishUk = (product) => strapi.documents(PRODUCT_UID).publish({ documentId: product.documentId, locale: "uk" });

  test("an order, its cancel and its restore move numberOf and stockBase on every row", async () => {
    const coal = await f.catalog.coal();
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    const placed = await order(coal);
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
    await f.updateOrder(placed, { orderStatus: CANCELLED });
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    await f.updateOrder(placed, { orderStatus: PROCESSING });
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
  });

  test("every admin write leaves one stock on all rows of the product", async () => {
    const coal = await f.catalog.coal();
    await order(coal);
    const steps = [
      ["save", async () => saveForm(coal, (await openForm(coal))({ descriptions: "saved" }))],
      ["publish", async () => publishForm(coal, (await openForm(coal))({ descriptions: "published" }))],
      ["unpublish ru", () => admin("POST", `${CONTENT_MANAGER}/${coal.documentId}/actions/unpublish?locale=ru`, {})],
      ["publish ru", async () => publishForm(coal, (await openForm(coal, "ru"))(), "ru")],
      ["discard uk draft", async () => admin("POST", `${CONTENT_MANAGER}/${coal.documentId}/actions/discard?locale=uk`, {
        compatibilityDraftVersion: (await openForm(coal))().compatibilityDraftVersion,
      })],
      [
        "bulk publish",
        async () => admin("POST", `${CONTENT_MANAGER}/actions/bulkPublish?locale=uk`, {
          documentIds: [coal.documentId], locale: "uk", compatibilityDraftVersions: [{
            documentId: coal.documentId, locale: "uk", updatedAt: (await openForm(coal))().compatibilityDraftVersion.updatedAt,
          }],
        }),
      ],
    ];
    for (const [name, step] of steps) {
      const response = await step();
      assert.ok(response.status < 300, `${name}: ${JSON.stringify(response.body)}`);
      assert.deepEqual(await sameStock(coal), [1], name);
      await order(coal);
      assert.deepEqual(await sameStock(coal), [0], `${name}, then an order`);
      await f.setStock(coal, 1);
      await strapi.db.connection(strapi.db.metadata.get(PRODUCT_UID).tableName)
        .where("document_id", coal.documentId)
        .update({ stock_base: 1 });
    }
  });

  test("a new locale takes the current stock even from a form filled before an order", async () => {
    const product = await f.createProduct({ name: "Uk first", stock: 3 });
    const init = await admin("GET", "/content-manager/init");
    const schema = init.body.data.contentTypes.find(type => type.uid === PRODUCT_UID);
    const form = (await openForm(product))({
      compatibilityDraftVersion: schema.attributes.compatibilityDraftVersion.default,
      name: "Ru later",
      slug: `ru-later-${randomUUID()}`,
      product: [{ __component: "products.coal" }],
    });
    await order(product);
    const added = await saveForm(product, form, "ru");
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.deepEqual(await stockOf(product), [2, 2, 2]);
    const published = await publishForm(product, (await openForm(product, "ru"))({}), "ru");
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.deepEqual(await stockOf(product), [2, 2, 2, 2]);
  });

  test("a clone gets its own stock and leaves the source alone", async () => {
    const coal = await f.catalog.coal();
    const form = (await openForm(coal))({ name: "Coal copy", slug: `coal-copy-${randomUUID()}`, numberOf: 9 });
    const cloned = await admin("POST", `${CONTENT_MANAGER}/clone/${coal.documentId}?locale=uk`, form);
    assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
    const copy = { documentId: cloned.body.data.documentId };
    assert.equal(cloned.body.data.numberOf, 9);
    assert.equal(cloned.body.data.stockBase, 9);
    assert.deepEqual((await stockOf(copy)).every((stock) => stock === 9), true);
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
  });

  const holdOf = async (product) => [
    ...new Set((await f.products().where("document_id", product.documentId).select("restock_held_until")).map((row) => row.restock_held_until && new Date(row.restock_held_until).toISOString())),
  ];
  const holdProduct = (product, until) =>
    strapi.db
      .connection(strapi.db.metadata.get(PRODUCT_UID).tableName)
      .where("document_id", product.documentId)
      .update({ restock_held_until: new Date(until) });
  const UNTIL = "2027-01-01T00:00:00.000Z";

  test("a stock change by hand ends the restock hold on every row, a save that keeps the stock does not", async () => {
    const coal = await f.catalog.coal();
    await holdProduct(coal, UNTIL);
    const kept = await saveForm(coal, (await openForm(coal))({ descriptions: "same stock" }));
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.deepEqual(await holdOf(coal), [UNTIL]);
    const typedSame = await saveForm(coal, (await openForm(coal))({ numberOf: 2 }));
    assert.equal(typedSame.status, 200, JSON.stringify(typedSame.body));
    assert.deepEqual(await holdOf(coal), [UNTIL]);
    const changed = await saveForm(coal, (await openForm(coal))({ numberOf: 7 }));
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(await stockOf(coal), [7, 7, 7, 7]);
    assert.deepEqual(await holdOf(coal), [null]);
  });

  test("a save cannot write the hold: null or a date in the data leaves it as it is", async () => {
    const coal = await f.catalog.coal();
    await holdProduct(coal, UNTIL);
    for (const restockHeldUntil of [null, "2030-01-01T00:00:00.000Z"]) {
      const form = await openForm(coal);
      const body = { ...form({ descriptions: "stale form" }), restockHeldUntil };
      const saved = await saveForm(coal, body);
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.deepEqual(await holdOf(coal), [UNTIL], String(restockHeldUntil));
    }
    await strapi.documents(PRODUCT_UID).update({
      documentId: coal.documentId,
      locale: "uk",
      data: { descriptions: "api", restockHeldUntil: null },
    });
    assert.deepEqual(await holdOf(coal), [UNTIL]);
  });

  test("a new product ignores a restock hold sent by the client", async () => {
    const coal = await f.catalog.coal();
    const source = await strapi.db
      .query(PRODUCT_UID)
      .findOne({ where: { documentId: coal.documentId, locale: "uk", publishedAt: null }, populate: ["category", "previewImage"] });
    const name = `Held on create ${randomUUID()}`;
    await strapi.documents(PRODUCT_UID).create({
      locale: "uk",
      status: "draft",
      data: {
        name,
        slug: `held-${randomUUID()}`,
        price: 100,
        discount: "0",
        numberOf: 1,
        likes: 0,
        category: source.category.documentId,
        previewImage: source.previewImage.id,
        product: [{ __component: "products.coal" }],
        restockHeldUntil: new Date(UNTIL),
      },
    });
    const rows = await f.products().where("name", name).select("restock_held_until");
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.restock_held_until === null));
  });

  test("a clone does not inherit the restock hold of its source", async () => {
    const coal = await f.catalog.coal();
    await holdProduct(coal, UNTIL);
    const form = (await openForm(coal))({ name: "Held copy", slug: `held-copy-${randomUUID()}` });
    const cloned = await admin("POST", `${CONTENT_MANAGER}/clone/${coal.documentId}?locale=uk`, form);
    assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
    assert.deepEqual(await holdOf({ documentId: cloned.body.data.documentId }), [null]);
    assert.equal(cloned.body.data.restockHeldUntil ?? null, null);
    assert.deepEqual(await holdOf(coal), [UNTIL]);
  });

  test("an order stock move does not end the restock hold", async () => {
    const coal = await f.catalog.coal();
    await holdProduct(coal, UNTIL);
    await order(coal);
    assert.deepEqual(await holdOf(coal), [UNTIL]);
  });

  test("a stock change from a form opened before an order is refused and saves nothing", async () => {
    const coal = await f.catalog.coal();
    const form = await openForm(coal);
    await order(coal);
    const refused = await saveForm(coal, form({ numberOf: 10, descriptions: "lost edit" }));
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error.details.code, "STOCK_CHANGED");
    assert.equal(refused.body.error.name, "ValidationError");
    assert.deepEqual(
      refused.body.error.details.errors.map(({ path, message }) => [path, message]),
      [[["numberOf"], refused.body.error.message]]
    );
    assert.equal(
      refused.body.error.message,
      "The stock of this product changed while the form was open and is now 1. Nothing was saved. Reload the page and set the stock again: until you reload, the stock field keeps showing the number you typed, not the real stock."
    );
    const publishRefused = await publishForm(coal, form({ numberOf: 10 }));
    assert.equal(publishRefused.status, 400, JSON.stringify(publishRefused.body));
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
    assert.ok((await rowsOf(coal)).every((row) => row.descriptions !== "lost edit"));

    const reloaded = await openForm(coal);
    const saved = await saveForm(coal, reloaded({ numberOf: 10 }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(await stockOf(coal), [10, 10, 10, 10]);
  });

  test("two editors: the second stock change from an older form is refused, its other edits are not", async () => {
    const coal = await f.catalog.coal();
    const first = await openForm(coal);
    const second = await openForm(coal);
    assert.equal((await saveForm(coal, first({ numberOf: 5 }))).status, 200);
    const refused = await saveForm(coal, second({ numberOf: 3 }));
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error.details.code, "STOCK_CHANGED");
    const kept = await saveForm(coal, second({ descriptions: "second editor" }));
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.deepEqual(await stockOf(coal), [5, 5, 5, 5]);
  });

  test("REST and GraphQL change the stock only with the stockBase they read", async () => {
    const coal = await f.catalog.coal();
    const rest = (data) => api(`/api/products/${coal.documentId}?locale=uk`, { method: "PUT", body: { data } });
    const blind = await rest({ numberOf: 7 });
    assert.equal(blind.status, 400, JSON.stringify(blind.body));
    assert.equal(blind.body.error.details.code, "STOCK_BASE_REQUIRED");
    assert.equal((await rest({ numberOf: 2, descriptions: "same stock" })).status, 200);
    assert.equal((await rest({ descriptions: "no stock" })).status, 200);
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    const changed = await rest({ numberOf: 7, stockBase: 2 });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(await stockOf(coal), [7, 7, 7, 7]);

    await order(coal);
    const stale = await rest({ numberOf: 9, stockBase: 7 });
    assert.equal(stale.status, 400, JSON.stringify(stale.body));
    assert.equal(stale.body.error.details.code, "STOCK_CHANGED");

    const graphql = (numberOf, stockBase) =>
      api("/graphql", {
        body: {
          query: `mutation Stock($documentId: ID!, $data: ProductInput!) {
            updateProduct(documentId: $documentId, locale: "uk", data: $data) { data { attributes { numberOf stockBase } } }
          }`,
          variables: { documentId: coal.documentId, data: { numberOf, ...(stockBase === undefined ? {} : { stockBase }) } },
        },
      });
    const graphqlBlind = await graphql(4);
    assert.match(JSON.stringify(graphqlBlind.body.errors), /STOCK_BASE_REQUIRED|does not say which stock it started from/);
    const graphqlChanged = await graphql(4, 6);
    assert.equal(graphqlChanged.body.errors, undefined, JSON.stringify(graphqlChanged.body.errors));
    assert.deepEqual(graphqlChanged.body.data.updateProduct.data.attributes, { numberOf: 4, stockBase: 4 });
    assert.deepEqual(await stockOf(coal), [4, 4, 4, 4]);
  });

  test("MCP edits keep the stock unless the stock they read is current", async () => {
    const coal = await f.catalog.coal();
    const read = await callTool("get_product", { documentId: coal.documentId, locale: "uk" });
    assert.notEqual(read.isError, true, JSON.stringify(read));
    const loaded = read.structuredContent.data;
    assert.equal(loaded.stockBase, 2);
    const update = (changes) =>
      callTool("update_product", {
        documentId: coal.documentId,
        locale: "uk",
        data: {
          ...adminForm(strapi, PRODUCT_UID, loaded),
          previewImage: loaded.previewImage?.id ?? loaded.previewImage,
          product: [{ __component: "products.coal" }],
          ...changes,
        },
      });

    await order(coal);
    const staleEdit = await update({ descriptions: "mcp edit" });
    assert.notEqual(staleEdit.isError, true, JSON.stringify(staleEdit));
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);

    const staleChange = await update({ numberOf: 8 });
    assert.equal(staleChange.isError, true);
    assert.match(JSON.stringify(staleChange), /changed while the form was open/);

    const { stockBase: _base, ...withoutBase } = adminForm(strapi, PRODUCT_UID, loaded);
    const blind = await callTool("update_product", {
      documentId: coal.documentId,
      locale: "uk",
      data: { ...withoutBase, previewImage: loaded.previewImage?.id ?? loaded.previewImage, product: [{ __component: "products.coal" }] },
    });
    assert.equal(blind.isError, true);
    assert.match(JSON.stringify(blind), /The stock of this product is now 1 .*send numberOf 1 or leave it out/);
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);

    const changed = await update({ numberOf: 8, stockBase: 1 });
    assert.notEqual(changed.isError, true, JSON.stringify(changed));
    assert.deepEqual(await stockOf(coal), [8, 8, 8, 8]);
  });

  test("an order waiting on a publish of the same product goes through once the publish commits", async () => {
    const coal = await f.catalog.coal();
    const { holder, waiter } = await holdWhile(
      () => strapi.documents(PRODUCT_UID).publish({ documentId: coal.documentId, locale: "uk" }),
      () => order(coal)
    );
    assert.equal(holder.ok, true, holder.message);
    assert.equal(waiter.ok, true, waiter.message);
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
  });

  test("orders waiting on a bulk publish of their products all go through", async () => {
    const [first, second] = await twoProducts();
    const { holder, waiter } = await holdWhile(
      async () => {
        await publishUk(first);
        await publishUk(second);
      },
      () => Promise.all([order(first), order(second), order(first)])
    );
    assert.equal(holder.ok, true, holder.message);
    assert.equal(waiter.ok, true, waiter.message);
    assert.deepEqual(await stockOf(first), [0, 0, 0, 0]);
    assert.deepEqual(await stockOf(second), [1, 1, 1, 1]);
  });

  test("an order holding the rows makes publish and discard wait, and both keep the order's stock", async () => {
    for (const action of ["publish", "discardDraft"]) {
      const coal = await f.catalog.coal();
      const { holder, waiter } = await holdWhile(
        () => order(coal),
        () => strapi.documents(PRODUCT_UID)[action]({ documentId: coal.documentId, locale: "uk" })
      );
      assert.equal(holder.ok, true, holder.message);
      assert.equal(waiter.ok, true, waiter.message);
      assert.deepEqual(await stockOf(coal), [1, 1, 1, 1], action);
      await strapi.documents(PRODUCT_UID).publish({ documentId: coal.documentId, locale: "*" });
      assert.deepEqual(await stockOf(coal), [1, 1, 1, 1], `${action}, then publish`);
    }
  });

  test("an admin save racing an order keeps the order's stock, and so does the publish after it", async () => {
    const coal = await f.catalog.coal();
    const form = await openForm(coal);
    const { holder, waiter } = await holdWhile(
      () => order(coal),
      () => saveForm(coal, form({ descriptions: "saved during an order" }))
    );
    assert.equal(holder.ok, true, holder.message);
    assert.equal(waiter.value.status, 200, JSON.stringify(waiter.value.body));
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
    const published = await publishForm(coal, (await openForm(coal))({}));
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.deepEqual(await stockOf(coal), [1, 1, 1, 1]);
    assert.deepEqual(
      [...new Set((await rowsOf(coal)).filter((row) => row.locale === "uk").map((row) => row.descriptions))],
      ["saved during an order"]
    );
  });

  test("lowering the stock in a draft applies everywhere, so the site and orders agree", async () => {
    const coal = await f.catalog.coal();
    const saved = await saveForm(coal, (await openForm(coal))({ numberOf: 0 }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(await stockOf(coal), [0, 0, 0, 0]);
    const live = await strapi.documents(PRODUCT_UID).findOne({ documentId: coal.documentId, locale: "uk", status: "published" });
    assert.equal(live.numberOf, 0);
    const refused = await outcome(order(coal));
    assert.equal(refused.code, "OUT_OF_STOCK");
    assert.equal(refused.error.details.items[0].available, 0);
  });

  /** `first` runs and holds its locks; `second` starts and waits; then `first` continues into a deadlock. */
  const deadlock = async (first, then, second) => {
    let ready;
    const started = new Promise((done) => (ready = done));
    let release;
    const gate = new Promise((done) => (release = done));
    let holderPid;
    const holder = outcome(
      strapi.db.transaction(async ({ trx }) => {
        holderPid = await backendPid(trx);
        await first();
        ready();
        await gate;
        await then();
      })
    ).finally(() => ready());
    await started;
    const waiter = outcome(second());
    try {
      await waitForLockWaiter(holderPid);
    } finally {
      release();
      await Promise.all([holder, waiter]);
    }
    return { holder: await holder, waiter: await waiter };
  };

  const assertOrderAndPublishOutcome = async (placed, bulk, products, previousOrders, ordersIfPlaced) => {
    assert.notEqual(placed.ok, bulk.ok, "Exactly one transaction must commit");
    const refused = placed.ok ? bulk : placed;
    assert.equal(refused.code, "STOCK_BUSY");
    assert.match(
      refused.message,
      placed.ok ? /being changed by an order or another save/ : /being changed by another request/
    );
    assert.equal(await f.orderCount(), previousOrders + (placed.ok ? ordersIfPlaced : 0));
    for (const product of products) {
      assert.deepEqual(await sameStock(product), [placed.ok ? 1 : 2]);
    }
  };

  test("a bulk publish competing with a two-product order leaves both stocks consistent", async () => {
    const [first, second] = await twoProducts();
    const previousOrders = await f.orderCount();
    const { holder: bulk, waiter: placed } = await deadlock(
      () => publishUk(second),
      () => publishUk(first),
      () =>
        f.createOrder([
          { compositeId: first.compositeId, quantity: 1 },
          { compositeId: second.compositeId, quantity: 1 },
        ])
    );
    await assertOrderAndPublishOutcome(placed, bulk, [first, second], previousOrders, 1);
  });

  test("two orders in one transaction competing with a bulk publish commit or roll back together", async () => {
    const [first, second] = await twoProducts();
    const previousOrders = await f.orderCount();
    const { holder: placed, waiter: bulk } = await deadlock(
      () => order(first),
      () => order(second),
      () =>
        strapi.db.transaction(async () => {
          await publishUk(second);
          await publishUk(first);
        })
    );
    await assertOrderAndPublishOutcome(placed, bulk, [first, second], previousOrders, 2);
  });

  test("rows that disagree from before get the lowest stock on the next write of any kind", async () => {
    const table = strapi.db.metadata.get(PRODUCT_UID).tableName;
    for (const write of [
      (product) => strapi.documents(PRODUCT_UID).publish({ documentId: product.documentId, locale: "uk" }),
      (product) => strapi.documents(PRODUCT_UID).discardDraft({ documentId: product.documentId, locale: "uk" }),
      (product) => strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "ru", data: { descriptions: "x" } }),
    ]) {
      const coal = await f.catalog.coal();
      const [, published] = await rowsOf(coal);
      await f.db(table).where("id", published.id).update({ number_of: 5, stock_base: 5 });
      await write(coal);
      assert.deepEqual(await sameStock(coal), [2]);
    }
  });

  const assertNegativeRefused = (response, label) => {
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error.name, "ValidationError", label);
    assert.deepEqual(
      response.body.error.details.errors.map(({ path, message }) => ({ path, message })),
      [{ path: ["numberOf"], message: "numberOf must be greater than or equal to 0" }],
      label
    );
  };

  test("a negative stock typed into a draft is refused and reaches no row", async () => {
    const coal = await f.catalog.coal();
    assertNegativeRefused(await saveForm(coal, (await openForm(coal))({ numberOf: -5 })), "admin save");
    assertNegativeRefused(await publishForm(coal, (await openForm(coal))({ numberOf: -5 })), "admin publish");
    assertNegativeRefused(
      await api(`/api/products/${coal.documentId}?locale=uk`, { method: "PUT", body: { data: { numberOf: -1, stockBase: 2 } } }),
      "REST"
    );
    await assert.rejects(
      strapi.documents(PRODUCT_UID).update({ documentId: coal.documentId, locale: "ru", data: { numberOf: -1, stockBase: 2 } }),
      /greater than or equal to 0/
    );
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
  });

  test("a new product or a clone cannot start with a negative stock", async () => {
    await assert.rejects(f.createProduct({ name: "Negative", stock: -1, publish: false }), /greater than or equal to 0/);
    const coal = await f.catalog.coal();
    const form = (await openForm(coal))({ name: "Negative copy", slug: `negative-copy-${randomUUID()}`, numberOf: -3 });
    assertNegativeRefused(await admin("POST", `${CONTENT_MANAGER}/clone/${coal.documentId}?locale=uk`, form), "clone");
    assert.equal(await f.products().where("name", "Negative copy").first(), undefined);
  });

  test("a product that already has a negative stock can still be edited, cloned and given a real stock", async () => {
    const coal = await f.catalog.coal();
    await f.products().where("document_id", coal.documentId).update({ number_of: -2, stock_base: -2 });
    const kept = await saveForm(coal, (await openForm(coal))({ descriptions: "legacy" }));
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.deepEqual(await sameStock(coal), [-2]);

    const form = (await openForm(coal))({ name: "Legacy copy", slug: `legacy-copy-${randomUUID()}` });
    const cloned = await admin("POST", `${CONTENT_MANAGER}/clone/${coal.documentId}?locale=uk`, form);
    assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
    assert.deepEqual(await sameStock({ documentId: cloned.body.data.documentId }), [-2]);

    assertNegativeRefused(await saveForm(coal, (await openForm(coal))({ numberOf: -3 })), "another negative");
    const fixed = await saveForm(coal, (await openForm(coal))({ numberOf: 4 }));
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.deepEqual(await stockOf(coal), [4, 4, 4, 4]);
  });

  test("a new locale saved from the form without the shared fields keeps the stock", async () => {
    const product = await f.createProduct({ name: "Shared fields", stock: 3 });
    const sharedFields = Object.entries(strapi.contentType(PRODUCT_UID).attributes)
      .filter(([, attribute]) => attribute.pluginOptions?.i18n?.localized === false)
      .map(([name]) => name);
    assert.ok(sharedFields.includes("numberOf") && sharedFields.includes("stockBase"));
    const localized = (changes) => {
      const form = {
        name: "Shared fields ru",
        slug: `shared-fields-ru-${randomUUID()}`,
        product: [{ __component: "products.coal" }],
        ...changes,
      };
      for (const name of sharedFields) if (!(name in changes)) delete form[name];
      return form;
    };
    await order(product);

    const changed = await saveForm(product, localized({ numberOf: 9 }), "ru");
    assert.equal(changed.status, 400, JSON.stringify(changed.body));
    assert.equal(changed.body.error.details.code, "STOCK_BASE_REQUIRED");
    assert.match(changed.body.error.message, /^The stock of this product is now 2 .*Reload the page and set the stock again/);
    assert.deepEqual(await stockOf(product), [2, 2]);

    const added = await saveForm(product, localized({}), "ru");
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.equal(added.body.data.numberOf, 2);
    assert.deepEqual(await stockOf(product), [2, 2, 2]);
  });

  test("an editor whose role cannot send stockBase keeps other edits but cannot change the stock", async () => {
    const editorRole = await strapi.db.query("admin::role").findOne({ where: { code: "strapi-editor" } });
    const permissions = await strapi.db.query("admin::permission").findMany({
      where: { role: editorRole.id, subject: PRODUCT_UID },
    });
    for (const permission of permissions.filter(({ properties }) => properties?.fields?.includes("stockBase"))) {
      await strapi.db.query("admin::permission").update({
        where: { id: permission.id },
        data: { properties: { ...permission.properties, fields: permission.properties.fields.filter((field) => field !== "stockBase") } },
      });
    }
    try {
      const editor = await adminClient(strapi, app.url, { role: editorRole.id });
      const coal = await f.catalog.coal();
      const opened = await editor("GET", `${CONTENT_MANAGER}/${coal.documentId}?locale=uk`);
      assert.equal(opened.status, 200, JSON.stringify(opened.body));
      assert.equal(opened.body.data.stockBase, undefined);
      const form = (changes) => adminForm(strapi, PRODUCT_UID, opened.body.data, changes);
      const save = (body) => editor("PUT", `${CONTENT_MANAGER}/${coal.documentId}?locale=uk`, body);

      const edited = await save(form({ descriptions: "editor edit" }));
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      const refused = await save(adminForm(strapi, PRODUCT_UID, edited.body.data, { numberOf: 7 }));
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.error.details.code, "STOCK_BASE_REQUIRED");
      assert.match(refused.body.error.message, /Reload the page and set the stock again/);
      assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    } finally {
      for (const permission of permissions) {
        await strapi.db.query("admin::permission").update({ where: { id: permission.id }, data: { properties: permission.properties } });
      }
    }
  });

  test("bulk unpublish, unpublish with discard, deleting a locale and bulk delete leave one stock on the rows left", async () => {
    const steps = [
      ["bulk unpublish", (coal) => admin("POST", `${CONTENT_MANAGER}/actions/bulkUnpublish?locale=uk`, { documentIds: [coal.documentId] })],
      [
        "unpublish with discard",
        async (coal) => admin("POST", `${CONTENT_MANAGER}/${coal.documentId}/actions/unpublish?locale=uk`, {
          discardDraft: true, compatibilityDraftVersion: (await openForm(coal))().compatibilityDraftVersion,
        }),
      ],
      ["delete one locale", (coal) => admin("DELETE", `${CONTENT_MANAGER}/${coal.documentId}?locale=ru`)],
      ["bulk delete one locale", (coal) => admin("POST", `${CONTENT_MANAGER}/actions/bulkDelete?locale=ru`, { documentIds: [coal.documentId] })],
    ];
    for (const [name, step] of steps) {
      const coal = await f.catalog.coal();
      await order(coal);
      const response = await step(coal);
      assert.ok(response.status < 300, `${name}: ${JSON.stringify(response.body)}`);
      const rows = await rowsOf(coal);
      assert.ok(rows.length > 0 && rows.length < 4, `${name}: ${rows.length} rows left`);
      assert.deepEqual(await sameStock(coal), [1], name);
      await order(coal);
      assert.deepEqual(await sameStock(coal), [0], `${name}, then an order`);
    }
  });

  test("an order or a product save holding a product does not block linking that product to a category", async () => {
    const coal = await f.catalog.coal();
    const [row] = await rowsOf(coal);
    const link = strapi.db.metadata.get(PRODUCT_UID).attributes.category.joinTable;
    const category = await strapi
      .documents("api::category.category")
      .create({ data: { name: `linked ${randomUUID()}` }, status: "published" });
    const [categoryRow] = await f
      .db(strapi.db.metadata.get("api::category.category").tableName)
      .where("document_id", category.documentId)
      .select("id");
    const rolledBack = new Error("rolled back");
    const writes = [
      ["order", () => order(coal)],
      [
        "save",
        () => strapi.documents(PRODUCT_UID).update({ documentId: coal.documentId, locale: "uk", data: { descriptions: "held" } }),
      ],
    ];
    for (const [name, write] of writes) {
      let ready;
      const started = new Promise((done) => (ready = done));
      let release;
      const gate = new Promise((done) => (release = done));
      const holder = outcome(
        strapi.db.transaction(async () => {
          await write();
          ready();
          await gate;
          throw rolledBack;
        })
      ).finally(() => ready());
      await started;
      const linked = await outcome(
        f.db.transaction(async (trx) => {
          await trx.raw("set local lock_timeout = 1000");
          await trx(link.name).insert({
            [link.joinColumn.name]: row.id,
            [link.inverseJoinColumn.name]: categoryRow.id,
          });
          throw rolledBack;
        })
      );
      release();
      assert.equal((await holder).error, rolledBack, name);
      assert.equal(linked.error, rolledBack, `${name}: ${linked.message}`);
    }
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
  });

  test("rows with no stockBase, left by a write outside the Document Service, are filled at startup", async () => {
    const coal = await f.catalog.coal();
    await f.products().where("document_id", coal.documentId).update({ stock_base: null });
    await require("../src/index.js").bootstrap({ strapi });
    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    const changed = await saveForm(coal, (await openForm(coal))({ numberOf: 6 }));
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(await stockOf(coal), [6, 6, 6, 6]);
  });

  test("the pre-flight check stops a Strapi 4 database that lacks a column the Strapi 5 data migration copies", async () => {
    const rolledBack = new Error("rolled back");
    const table = strapi.db.metadata.get(PRODUCT_UID).tableName;
    const asStrapi4 = (dropStockBase) =>
      f.db.transaction(async (trx) => {
        await trx.raw("alter table ?? rename column document_id to v4_document_id", [table]);
        if (dropStockBase) await trx.raw("alter table ?? drop column stock_base", [table]);
        await checkColumns.up(trx, strapi.db);
        throw rolledBack;
      });
    await assert.rejects(asStrapi4(true), (error) => {
      assert.match(error.message, /lacks columns the Strapi 5 data migration copies: products\.stock_base\./);
      return true;
    });
    await assert.rejects(asStrapi4(false), rolledBack);
    await checkColumns.up(f.db, strapi.db);
    assert.ok(await f.db.schema.hasColumn(table, "document_id"));
  });

  test("the migration fills stockBase from numberOf and lets roles that edit numberOf send it", async () => {
    const coal = await f.catalog.coal();
    const table = strapi.db.metadata.get(PRODUCT_UID).tableName;
    await f.db(table).where("document_id", coal.documentId).update({ stock_base: null });
    const editor = await strapi.db.query("admin::role").findOne({ where: { code: "strapi-editor" } });
    const [permission] = await strapi.db.query("admin::permission").findMany({
      where: { role: editor.id, subject: PRODUCT_UID, action: "plugin::content-manager.explorer.update" },
    });
    const withoutBase = permission.properties.fields.filter((field) => field !== "stockBase");
    assert.ok(withoutBase.includes("numberOf"));
    await strapi.db.query("admin::permission").update({
      where: { id: permission.id },
      data: { properties: { ...permission.properties, fields: withoutBase } },
    });

    await addStockBase.up(f.db);
    await addStockBase.up(f.db);

    assert.deepEqual(await stockOf(coal), [2, 2, 2, 2]);
    const migrated = await strapi.db.query("admin::permission").findOne({ where: { id: permission.id } });
    assert.deepEqual(
      migrated.properties.fields.filter((field) => field === "stockBase"),
      ["stockBase"]
    );
  });
});
